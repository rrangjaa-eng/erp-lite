-- 스키마 선언으로 못 적는 보호 장치(트리거). 0000_init 을 다시 만들면 이 파일도 다시 만든다.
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
