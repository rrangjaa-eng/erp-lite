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
CREATE TRIGGER approval_steps_append_only BEFORE UPDATE OR DELETE ON approval_steps
  FOR EACH ROW EXECUTE FUNCTION deny_change();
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
-- 결정은 그 단계 담당자만. 반려·돌려보내기는 expense.manage 도 한다(막힌 건을 푸는 길).
CREATE FUNCTION check_decision_actor() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  step approval_steps;
BEGIN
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
