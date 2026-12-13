-- medicines SELECT RLS includes public.admin_can() in its predicate.
-- SECURITY DEFINER keeps the result limited to a boolean capability check.
GRANT EXECUTE ON FUNCTION public.admin_can(text) TO anon;
