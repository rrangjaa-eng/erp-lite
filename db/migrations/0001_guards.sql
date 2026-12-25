-- 스키마 선언으로 못 적는 보호 장치(함수·트리거). 0000_init 을 다시 만들면 이 파일도 다시 만든다.
-- 「활성 사용자의 역할 능력 합집합」. 능력 판정의 정의는 여기 하나다(앱도 이 함수를 부른다).
CREATE FUNCTION user_capabilities(integer) RETURNS TABLE (capability capability)
LANGUAGE sql STABLE AS $$
  SELECT rc.capability FROM user_roles ur
    JOIN role_capabilities rc ON rc.role_id = ur.role_id
    JOIN users u ON u.id = ur.user_id
    WHERE u.id = $1 AND u.active
$$;
--> statement-breakpoint
CREATE FUNCTION is_active(integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM users u WHERE u.id = $1 AND u.active)
$$;
--> statement-breakpoint
-- 끝난 승인 단계: 단계의 상태 칸 approved_by 가 차 있다(승인 취소는 비운다). 정의는 여기 하나다.
-- 기록 순서로 알아내지 않는다: 기록 번호는 잠금 전에 나와 커밋 순서와 다를 수 있다(D-043).
CREATE FUNCTION approval_step_completed(integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT approved_by IS NOT NULL FROM approval_steps WHERE id = $1), false)
$$;
--> statement-breakpoint
-- 사유의 「빈 값」 정의는 여기 하나다. 로캘마다 다른 [:space:] 대신 글자를 적는다
-- (앱 src/flow/input.ts 의 BLANK 와 같은 목록, reason-text.test.ts 가 맞대 본다).
CREATE FUNCTION has_text(text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce($1 ~ '[^\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]', false)
$$;
--> statement-breakpoint
-- 반려·돌려보내기·지급 취소의 사유 필수(지출 §4-1).
ALTER TABLE approval_events ADD CONSTRAINT approval_events_reason
  CHECK (kind NOT IN ('rejected', 'sent_back') OR has_text(comment));
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_cancel_reason
  CHECK (cancelled_at IS NULL OR has_text(cancel_reason));
--> statement-breakpoint
CREATE FUNCTION deny_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER admin_events_append_only BEFORE UPDATE OR DELETE ON admin_events
  FOR EACH ROW EXECUTE FUNCTION deny_change();
--> statement-breakpoint
CREATE TRIGGER approval_events_append_only BEFORE UPDATE OR DELETE ON approval_events
  FOR EACH ROW EXECUTE FUNCTION deny_change();
--> statement-breakpoint
CREATE FUNCTION deny_tax_method_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.method IS DISTINCT FROM OLD.method THEN
    RAISE EXCEPTION 'tax method is fixed';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tax_kinds_method_fixed BEFORE UPDATE OF method ON tax_kinds
  FOR EACH ROW EXECUTE FUNCTION deny_tax_method_change();
--> statement-breakpoint
CREATE TRIGGER expense_rounds_append_only BEFORE UPDATE OR DELETE ON expense_rounds
  FOR EACH ROW EXECUTE FUNCTION deny_change();
--> statement-breakpoint
CREATE TRIGGER expense_round_files_append_only BEFORE UPDATE OR DELETE ON expense_round_files
  FOR EACH ROW EXECUTE FUNCTION deny_change();
--> statement-breakpoint
-- 지우지 못한다. 고치는 것은 결재 기록 트리거(check_decision_actor) 안에서 상태 칸(담당자·승인한 사람)만.
CREATE FUNCTION guard_approval_step() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  state_columns text[] := '{actor_id,approved_by,has_approved}';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF pg_trigger_depth() > 1 AND to_jsonb(NEW) - state_columns = to_jsonb(OLD) - state_columns THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER approval_steps_append_only BEFORE UPDATE OR DELETE ON approval_steps
  FOR EACH ROW EXECUTE FUNCTION guard_approval_step();
--> statement-breakpoint
-- 회차의 결재 줄: 승인 단계가 하나 이상이고, 작성자가 담당인 단계는 본인 처리일 때뿐이다.
-- 커밋 때 본다(회차와 단계가 한 트랜잭션 안에서 차례로 들어간다).
CREATE FUNCTION check_round_steps() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  author integer;
  self_on boolean;
  others integer;
  own integer;
  own_self integer;
BEGIN
  SELECT e.author_id, r.self_handling INTO author, self_on
    FROM expense_rounds r JOIN expenses e ON e.id = r.expense_id
    WHERE r.expense_id = NEW.expense_id AND r.round = NEW.round;
  SELECT count(*) FILTER (WHERE actor_id <> author),
      count(*) FILTER (WHERE actor_id = author),
      count(*) FILTER (WHERE actor_id = author AND source_kind = 'self')
    INTO others, own, own_self
    FROM approval_steps
    WHERE expense_id = NEW.expense_id AND round = NEW.round AND NOT is_pay;
  IF others + own = 0 THEN
    RAISE EXCEPTION 'a round needs an approval step';
  END IF;
  IF own > 0 AND NOT (self_on AND others = 0 AND own = 1 AND own_self = 1) THEN
    RAISE EXCEPTION 'self approval is not allowed';
  END IF;
  IF EXISTS (SELECT 1 FROM approval_steps
      WHERE expense_id = NEW.expense_id AND round = NEW.round AND is_pay
        AND actor_id = author AND NOT (self_on AND source_kind = 'self')) THEN
    RAISE EXCEPTION 'self payment is not allowed';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- 결재 단계는 아직 승인 안 된 채로, 회차에 결재 기록·지급이 생기기 전에만 들어간다.
-- 그 뒤에 단계를 더하면 앞서 확인한 지급·승인이 틀어진다. 지출결의 줄을 잡고 본다(D-041 순서).
CREATE FUNCTION check_new_step() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_expense_records(NEW.expense_id);
  IF NEW.approved_by IS NOT NULL OR NEW.has_approved THEN
    RAISE EXCEPTION 'a new step starts unapproved';
  END IF;
  IF EXISTS (SELECT 1 FROM payments p WHERE p.expense_id = NEW.expense_id AND p.round = NEW.round)
      OR EXISTS (SELECT 1 FROM approval_events v JOIN approval_steps s ON s.id = v.step_id
        WHERE s.expense_id = NEW.expense_id AND s.round = NEW.round) THEN
    RAISE EXCEPTION 'the round has started: no more steps';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER approval_steps_checked BEFORE INSERT ON approval_steps
  FOR EACH ROW EXECUTE FUNCTION check_new_step();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER expense_rounds_steps AFTER INSERT ON expense_rounds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_round_steps();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER approval_steps_round_rules AFTER INSERT ON approval_steps
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_round_steps();
--> statement-breakpoint
-- 결재 자격의 정본(설정 §5-5). 결재선 풀기·행동 때 확인·막힌 곳·담당 바꾸기 트리거가 이 함수들만 쓴다.
-- 매개변수 이름의 p_ 는 같은 이름의 칸에 가려지지 않게 붙인다.
-- 담당 종류별 「지금 그 자리인가」. self 는 자리가 아니라 step_qualified 가 따로 본다.
CREATE FUNCTION source_holds(p_user integer, p_kind source_kind, p_team integer, p_role integer, p_person integer)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(CASE
    WHEN p_kind = 'backup' THEN EXISTS (
      SELECT 1 FROM user_capabilities(p_user) c WHERE c.capability = 'expense.backup_approve')
    WHEN p_kind = 'pay_fallback' THEN EXISTS (
      SELECT 1 FROM user_capabilities(p_user) c WHERE c.capability = 'pay')
    WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p_user AND u.active) THEN false
    WHEN p_kind = 'team_lead' THEN EXISTS (
      SELECT 1 FROM teams t WHERE t.id = p_team AND t.lead_user_id = p_user)
    WHEN p_kind = 'role' THEN EXISTS (
      SELECT 1 FROM user_roles ur WHERE ur.user_id = p_user AND ur.role_id = p_role)
    WHEN p_kind = 'person' THEN p_user = p_person
    ELSE false END, false)
$$;
--> statement-breakpoint
-- jsonb 로 된 단계 하나(StepDef 모양)의 출처 자격. 팀장은 p_team 의 팀장.
CREATE FUNCTION step_source_holds(p_user integer, p_step jsonb, p_team integer)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_step ->> 'kind' IN ('team_lead', 'role', 'person')
    THEN source_holds(p_user, (p_step ->> 'kind')::source_kind, p_team,
      (p_step ->> 'roleId')::int, (p_step ->> 'userId')::int)
    ELSE false END
$$;
--> statement-breakpoint
-- 작성자 말고 그 일을 맡을 수 있는 사람(설정 §5-5 「맡을 다른 사람」). p_kind 는 'approve' 또는 'pay'.
CREATE FUNCTION others_for(p_kind text, p_author integer, p_team integer, p_snapshot jsonb)
RETURNS SETOF integer LANGUAGE sql STABLE AS $$
  SELECT u.id FROM users u
  WHERE u.active AND u.id <> p_author AND CASE WHEN p_kind = 'pay'
    THEN EXISTS (SELECT 1 FROM user_capabilities(u.id) c WHERE c.capability = 'pay')
    ELSE EXISTS (SELECT 1 FROM user_capabilities(u.id) c WHERE c.capability = 'expense.backup_approve')
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_snapshot -> 'steps') s(step)
        WHERE NOT (s.step ->> 'isPay')::boolean AND step_source_holds(u.id, s.step, p_team))
    END
$$;
--> statement-breakpoint
-- 본인 처리 스위치. 줄이 없으면 꺼짐.
CREATE FUNCTION self_switch_on() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT value ->> 'enabled' = 'true' FROM settings WHERE key = 'self_handling'), false)
$$;
--> statement-breakpoint
-- 그 사람이 지금 그 단계를 처리할 수 있는가(설정 §5-5 표). 「지금 차례·담당 = 나」는 부르는 쪽.
-- p_receiver 는 「지금 넘겨받는다면」.
CREATE FUNCTION step_qualified(p_step integer, p_user integer, p_receiver boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT CASE
    -- 작성자 본인이 담당: 본인 처리로 낸 회차 ∧ 스위치 켜짐 ∧ 지금도 맡을 다른 사람 없음.
    WHEN p_user = e.author_id THEN r.self_handling
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = p_user AND u.active)
      AND (NOT s.is_pay OR EXISTS (SELECT 1 FROM user_capabilities(p_user) c WHERE c.capability = 'pay'))
      AND self_switch_on()
      AND NOT EXISTS (SELECT 1 FROM others_for(CASE WHEN s.is_pay THEN 'pay' ELSE 'approve' END,
        e.author_id, r.team_id, r.route_snapshot))
    -- 남이 담당: 지급은 pay 만 본다. 승인은 본인 처리 단계를 넘겨받았으면 「맡을 다른 사람」, 아니면 원래 출처.
    ELSE EXISTS (SELECT 1 FROM users u WHERE u.id = p_user AND u.active) AND CASE
      WHEN s.is_pay THEN EXISTS (SELECT 1 FROM user_capabilities(p_user) c WHERE c.capability = 'pay')
      ELSE CASE s.source_kind
          WHEN 'self' THEN p_user IN (
            SELECT others_for('approve', e.author_id, r.team_id, r.route_snapshot))
          WHEN 'pay_fallback' THEN false
          ELSE source_holds(p_user, s.source_kind, s.source_team_id, s.source_role_id, s.source_user_id)
        END
        -- 넘겨받은 단계는 대체 승인자도 맡는다(지출 §4-5).
        OR ((p_receiver OR EXISTS (
            SELECT 1 FROM approval_events v WHERE v.step_id = s.id AND v.kind = 'reassign'))
          AND EXISTS (SELECT 1 FROM user_capabilities(p_user) c
            WHERE c.capability = 'expense.backup_approve'))
      END
    END
    FROM approval_steps s
    JOIN expense_rounds r ON r.expense_id = s.expense_id AND r.round = s.round
    JOIN expenses e ON e.id = s.expense_id
    WHERE s.id = p_step), false)
$$;
--> statement-breakpoint
-- 누가 무엇을 되돌리거나 결정할 수 있는가. 앱(can)과 아래 트리거가 이 함수들만 쓴다.
-- 관리 권한(expense.manage)은 남의 건에만 쓴다.
CREATE FUNCTION manages_expense(p_user integer, p_expense integer) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM user_capabilities(p_user) c WHERE c.capability = 'expense.manage')
    AND EXISTS (SELECT 1 FROM expenses e WHERE e.id = p_expense AND e.author_id <> p_user)
$$;
--> statement-breakpoint
-- 그 단계에 지금 그 결정 기록을 남길 수 있는가. 누가·어느 상태에서를 여기 한 곳이 정한다(D-045).
-- 상태는 expenses 의 status·current_seq 와 단계의 approved_by·has_approved 만 본다. 기록을 읽어 알아내지 않는다.
-- 어느 결정이든 활성인 사람만(지출 §4-6).
--   approved  : submitted 의 지금 승인 단계, 담당자
--   rejected  : submitted 의 지금 승인 단계, 담당자 또는 관리자(지출 §4-1)
--   sent_back : approved 의 지급 단계, 지급 담당자 또는 관리자. 살아 있는 지급이 없을 때
--   cancelled : submitted·approved 에서 바로 앞 승인 단계, 승인한 본인. 다음 단계가 이번 회차에 승인한 적
--               없고(취소했어도 한 것), 그 회차에 지급 줄이 생긴 적 없을 때
CREATE FUNCTION may_decide(p_step integer, p_user integer, p_kind approval_event_kind)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT is_active(p_user) AND coalesce((SELECT CASE p_kind
    WHEN 'approved' THEN e.status = 'submitted' AND s.seq = e.current_seq AND NOT s.is_pay
      AND s.approved_by IS NULL AND s.actor_id = p_user AND step_qualified(s.id, p_user)
    -- 자기 건 반려는 본인 처리 담당자도 못 한다(승인 전에는 회수한다).
    WHEN 'rejected' THEN e.status = 'submitted' AND s.seq = e.current_seq AND NOT s.is_pay
      AND s.approved_by IS NULL AND (manages_expense(p_user, s.expense_id)
        OR (s.actor_id = p_user AND p_user <> e.author_id AND step_qualified(s.id, p_user)))
    -- 작성자는 본인 처리 지급 담당일 때만(step_qualified 가 스위치·다른 사람 없음을 본다).
    WHEN 'sent_back' THEN e.status = 'approved' AND s.seq = e.current_seq AND s.is_pay
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.expense_id = s.expense_id
        AND p.round = s.round AND p.cancelled_at IS NULL)
      AND (manages_expense(p_user, s.expense_id)
        OR (s.actor_id = p_user AND step_qualified(s.id, p_user)))
    -- 지금 차례 바로 앞 단계만. 다음 단계의 반려·돌려보내기는 회차를 닫으므로 status 가 막는다.
    WHEN 'cancelled' THEN e.status IN ('submitted', 'approved') AND s.seq = e.current_seq - 1
      AND p_user = s.approved_by
      AND NOT EXISTS (SELECT 1 FROM approval_steps n WHERE n.expense_id = s.expense_id
        AND n.round = s.round AND n.seq = s.seq + 1 AND n.has_approved)
      AND NOT EXISTS (SELECT 1 FROM payments p
        WHERE p.expense_id = s.expense_id AND p.round = s.round)
    ELSE false END
    FROM approval_steps s JOIN expenses e ON e.id = s.expense_id AND e.round = s.round
    WHERE s.id = p_step), false)
$$;
--> statement-breakpoint
-- 지급 취소: 지급한 사람(지금 pay) 또는 작성자 아닌 관리자.
CREATE FUNCTION may_cancel_payment(p_expense integer, p_paid_by integer, p_user integer)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(p_user = p_paid_by
      AND EXISTS (SELECT 1 FROM user_capabilities(p_user) c WHERE c.capability = 'pay'), false)
    OR manages_expense(p_user, p_expense)
$$;
--> statement-breakpoint
-- 결재 기록·지급·결재 단계를 확인하기 전에 부른다. 지출결의 줄을 고쳐 잡아(값은 그대로) 같은 건의
-- 쓰기를 커밋까지 한 줄로 세운다. 잠그는 차례는 언제나 이 줄이 먼저다(앱도 버전 UPDATE 가 먼저).
-- 그 뒤의 질의는 앞서 커밋된 것과 같은 문장의 앞 줄이 고친 상태 칸을 본다(REPEATABLE READ 면 직렬화 오류).
CREATE FUNCTION lock_expense_records(p_expense integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE expenses SET version = version WHERE id = p_expense;
END;
$$;
--> statement-breakpoint
-- 담당 바꾸기 조건(지출 §3-6·§4-5). 담당자가 아닌 관리자가 쓴다.
CREATE FUNCTION check_reassign(p_event approval_events, p_step approval_steps)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT manages_expense(p_event.actor_id, p_step.expense_id) THEN
    RAISE EXCEPTION 'reassign needs expense.manage on another''s expense';
  END IF;
  IF approval_step_completed(p_step.id) THEN
    RAISE EXCEPTION 'reassign: the step is already approved';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM expenses e
      WHERE e.id = p_step.expense_id AND e.status IN ('submitted', 'approved')
        AND e.round = p_step.round AND e.current_seq = p_step.seq) THEN
    RAISE EXCEPTION 'reassign: not the current turn';
  END IF;
  -- 지급한 뒤에 지급 담당을 바꾸면 앞서 확인한 지급(may_pay)이 틀어진다.
  IF EXISTS (SELECT 1 FROM payments p WHERE p.expense_id = p_step.expense_id
      AND p.round = p_step.round AND p.cancelled_at IS NULL) THEN
    RAISE EXCEPTION 'reassign: the round is paid';
  END IF;
  IF p_event.from_actor_id IS DISTINCT FROM p_step.actor_id THEN
    RAISE EXCEPTION 'reassign: from is not the current actor';
  END IF;
  IF p_event.to_actor_id = p_step.actor_id THEN
    RAISE EXCEPTION 'reassign: same actor';
  END IF;
  IF NOT step_qualified(p_step.id, p_event.to_actor_id, true) THEN
    RAISE EXCEPTION 'reassign: receiver is not qualified';
  END IF;
END;
$$;
--> statement-breakpoint
-- 결재 기록 하나 = 상태 변경 하나. 지출결의 줄을 잡은 뒤 확인하고, 같은 자리에서 상태 칸
-- (단계의 actor_id·approved_by·has_approved, 지출결의의 status·current_seq·version)을 고친다.
-- 앱은 결정의 상태도 version 도 따로 쓰지 않는다(직접 넣은 기록도 낡은 화면의 요청을 CONFLICT 로 만든다).
-- 그래서 기록과 상태가 갈라지지 않고, 같은 문장의 다음 줄과 기다리던 다른 접속은 바뀐 상태를 본다(D-043·D-045).
-- 고친 뒤 기록이 빠지는 길은 막는다: 번호를 직접 주면(OVERRIDING SYSTEM VALUE) ON CONFLICT 로
-- 줄이 건너뛰어질 수 있으므로 거부한다. DB 가 낸 번호는 이 접속의 currval 이고 아직 어느 줄에도 없다.
CREATE FUNCTION check_decision_actor() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  step approval_steps;
  issued integer;
BEGIN
  BEGIN
    issued := currval(pg_get_serial_sequence('approval_events', 'id'));
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    issued := NULL;
  END;
  IF NEW.id IS DISTINCT FROM issued OR EXISTS (SELECT 1 FROM approval_events WHERE id = NEW.id) THEN
    RAISE EXCEPTION 'approval event ids are issued by the database';
  END IF;
  PERFORM lock_expense_records((SELECT expense_id FROM approval_steps WHERE id = NEW.step_id));
  SELECT * INTO step FROM approval_steps WHERE id = NEW.step_id;
  IF NEW.kind = 'reassign' THEN
    PERFORM check_reassign(NEW, step);
    UPDATE approval_steps SET actor_id = NEW.to_actor_id WHERE id = NEW.step_id;
    UPDATE expenses SET version = version + 1 WHERE id = step.expense_id;
    RETURN NEW;
  END IF;
  IF NEW.kind = 'approved' AND step.is_pay THEN
    RAISE EXCEPTION 'pay step cannot be approved';
  END IF;
  IF NEW.kind = 'sent_back' AND NOT step.is_pay THEN
    RAISE EXCEPTION 'only the pay step can be sent back';
  END IF;
  IF NOT may_decide(NEW.step_id, NEW.actor_id, NEW.kind) THEN
    RAISE EXCEPTION 'only the step actor can decide, or expense.manage on another''s expense, at the step''s turn';
  END IF;
  IF NEW.kind = 'approved' THEN
    UPDATE approval_steps SET approved_by = NEW.actor_id, has_approved = true WHERE id = NEW.step_id;
    -- 지급 단계는 맨 끝이라, 다음 순번이 지급 단계면 승인이 끝난 것이다.
    UPDATE expenses SET current_seq = step.seq + 1,
        status = CASE WHEN EXISTS (SELECT 1 FROM approval_steps n WHERE n.expense_id = step.expense_id
            AND n.round = step.round AND n.seq = step.seq + 1 AND n.is_pay)
          THEN 'approved'::expense_status ELSE 'submitted'::expense_status END
      WHERE id = step.expense_id;
  ELSIF NEW.kind = 'cancelled' THEN
    UPDATE approval_steps SET approved_by = NULL WHERE id = NEW.step_id;
    UPDATE expenses SET current_seq = step.seq, status = 'submitted' WHERE id = step.expense_id;
  ELSE
    UPDATE expenses SET current_seq = NULL, status = 'rejected' WHERE id = step.expense_id;
  END IF;
  UPDATE expenses SET version = version + 1 WHERE id = step.expense_id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER approval_events_actor BEFORE INSERT ON approval_events
  FOR EACH ROW EXECUTE FUNCTION check_decision_actor();
--> statement-breakpoint
-- 그 사람이 지금 그 회차를 지급할 수 있는가. 앱(지급 대상 목록·can)과 지급 트리거가 이 함수만 쓴다.
-- 이번 회차에 승인 단계가 하나 이상 있고 모두 끝났으며(취소한 승인은 아니다), 지급 단계의 담당자이며
-- 지금도 자격이 있어야 한다. 단계가 없는 회차는 지급하지 못한다(bool_and 는 빈 집합에 NULL).
-- 상태: 앱은 approved 에서 확인한 뒤, 같은 트랜잭션에서 paid 로 고치고 지급 줄을 넣는다(D-041 잠금 순서).
CREATE FUNCTION may_pay(p_expense integer, p_round integer, p_user integer)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM expenses e
    JOIN approval_steps s ON s.expense_id = e.id AND s.round = e.round AND s.is_pay
    WHERE e.id = p_expense AND e.round = p_round AND e.status IN ('approved', 'paid')
      AND s.actor_id = p_user AND step_qualified(s.id, p_user))
    AND coalesce((SELECT bool_and(approval_step_completed(s.id)) FROM approval_steps s
      WHERE s.expense_id = p_expense AND s.round = p_round AND NOT s.is_pay), false)
$$;
--> statement-breakpoint
-- 지급 줄은 취소되지 않은 채로만 들어간다. 취소는 아래 UPDATE 길(payments_cancel_only)뿐이다.
CREATE FUNCTION check_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_expense_records(NEW.expense_id);
  IF num_nonnulls(NEW.cancelled_at, NEW.cancelled_by, NEW.cancel_reason) > 0 THEN
    RAISE EXCEPTION 'a new payment starts uncancelled';
  END IF;
  IF NOT may_pay(NEW.expense_id, NEW.round, NEW.paid_by) THEN
    RAISE EXCEPTION 'paid_by cannot pay this round';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER payments_checked BEFORE INSERT ON payments
  FOR EACH ROW EXECUTE FUNCTION check_payment();
--> statement-breakpoint
-- 지급 줄은 한 번 취소하는 것 말고는 고치지도 지우지도 못한다.
CREATE FUNCTION payments_cancel_only() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cancel_columns text[] := '{cancelled_at,cancelled_by,cancel_reason}';
BEGIN
  IF OLD.cancelled_at IS NOT NULL
      OR to_jsonb(NEW) - cancel_columns IS DISTINCT FROM to_jsonb(OLD) - cancel_columns THEN
    RAISE EXCEPTION 'payments only allow cancelling once';
  END IF;
  IF NEW.cancelled_at IS NOT NULL
      AND NOT may_cancel_payment(OLD.expense_id, OLD.paid_by, NEW.cancelled_by) THEN
    RAISE EXCEPTION 'cancelled_by cannot cancel this payment';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER payments_cancel_only BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_cancel_only();
--> statement-breakpoint
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION deny_change();
