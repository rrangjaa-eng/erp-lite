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
-- 끝난 승인 단계: 그 단계의 마지막 기록이 승인이다(취소한 승인은 끝난 것이 아니다). 정의는 여기 하나다.
CREATE FUNCTION approval_step_completed(integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT kind = 'approved' FROM approval_events
    WHERE step_id = $1 ORDER BY id DESC LIMIT 1), false)
$$;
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
-- 지우지 못한다. 고치는 것은 다른 트리거(apply_reassign) 안에서 담당자 칸만.
CREATE FUNCTION guard_approval_step() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF pg_trigger_depth() > 1 AND to_jsonb(NEW) - 'actor_id' = to_jsonb(OLD) - 'actor_id' THEN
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
-- 결정은 그 단계 담당자만. 반려·돌려보내기는 expense.manage 도 한다(막힌 건을 푸는 길).
CREATE FUNCTION check_decision_actor() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  step approval_steps;
BEGIN
  -- 담당 바꾸기는 담당자가 아닌 관리자가 쓴다. 조건은 apply_reassign 이 본다.
  IF NEW.kind = 'reassign' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO step FROM approval_steps WHERE id = NEW.step_id;
  IF step.actor_id IS DISTINCT FROM NEW.actor_id AND NOT (
      NEW.kind IN ('rejected', 'sent_back') AND EXISTS (
        SELECT 1 FROM user_capabilities(NEW.actor_id) c WHERE c.capability = 'expense.manage')) THEN
    RAISE EXCEPTION 'only the step actor can decide';
  END IF;
  IF NEW.kind = 'approved' AND step.is_pay THEN
    RAISE EXCEPTION 'pay step cannot be approved';
  END IF;
  IF NEW.kind = 'sent_back' AND NOT step.is_pay THEN
    RAISE EXCEPTION 'only the pay step can be sent back';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER approval_events_actor BEFORE INSERT ON approval_events
  FOR EACH ROW EXECUTE FUNCTION check_decision_actor();
--> statement-breakpoint
-- 담당 바꾸기: actor_id 를 바꾸는 길은 이 기록을 넣는 것뿐이다(지출 §3-6·§4-5).
CREATE FUNCTION apply_reassign() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  step approval_steps;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM user_capabilities(NEW.actor_id) c
      WHERE c.capability = 'expense.manage') THEN
    RAISE EXCEPTION 'reassign needs expense.manage';
  END IF;
  SELECT * INTO step FROM approval_steps WHERE id = NEW.step_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM expenses e
      WHERE e.id = step.expense_id AND e.status IN ('submitted', 'approved')
        AND e.round = step.round AND e.current_seq = step.seq) THEN
    RAISE EXCEPTION 'reassign: not the current turn';
  END IF;
  IF NEW.from_actor_id IS DISTINCT FROM step.actor_id THEN
    RAISE EXCEPTION 'reassign: from is not the current actor';
  END IF;
  IF NEW.to_actor_id = step.actor_id THEN
    RAISE EXCEPTION 'reassign: same actor';
  END IF;
  IF NOT step_qualified(step.id, NEW.to_actor_id, true) THEN
    RAISE EXCEPTION 'reassign: receiver is not qualified';
  END IF;
  UPDATE approval_steps SET actor_id = NEW.to_actor_id WHERE id = step.id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER approval_events_reassign BEFORE INSERT ON approval_events
  FOR EACH ROW WHEN (NEW.kind = 'reassign') EXECUTE FUNCTION apply_reassign();
--> statement-breakpoint
CREATE FUNCTION check_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM approval_steps s
      WHERE s.expense_id = NEW.expense_id AND s.round = NEW.round AND s.is_pay
        AND s.actor_id = NEW.paid_by) THEN
    RAISE EXCEPTION 'paid_by is not the pay step actor';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM user_capabilities(NEW.paid_by) c WHERE c.capability = 'pay') THEN
    RAISE EXCEPTION 'paid_by cannot pay';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM approval_steps s
      WHERE s.expense_id = NEW.expense_id AND s.round = NEW.round AND NOT s.is_pay
        AND approval_step_completed(s.id)) THEN
    RAISE EXCEPTION 'the round has no approved step';
  END IF;
  IF EXISTS (SELECT 1 FROM expenses e
      JOIN expense_rounds r ON r.expense_id = e.id AND r.round = NEW.round
      WHERE e.id = NEW.expense_id AND e.author_id = NEW.paid_by AND NOT r.self_handling) THEN
    RAISE EXCEPTION 'self payment is not allowed';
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
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER payments_cancel_only BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_cancel_only();
--> statement-breakpoint
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION deny_change();
