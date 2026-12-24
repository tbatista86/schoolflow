-- setup.sql da prova tenancy-rls-spike (design D2 e D12).
-- Executado como spike_owner (login temporário), numa única transação aberta por admin.ts.
-- spike_owner é dono do banco (passo 2): não precisa de SUPERUSER, CREATEDB nem CREATEROLE.

-- Só spike_app (além do dono) pode se conectar ao banco da prova.
REVOKE ALL ON DATABASE schoolflow_spike_rls FROM PUBLIC;
GRANT CONNECT ON DATABASE schoolflow_spike_rls TO spike_app;

-- Função de contexto (D12): STABLE, SECURITY INVOKER, fail-closed com NULLIF.
CREATE SCHEMA app;

CREATE FUNCTION app.current_school_id() RETURNS uuid
  LANGUAGE sql
  STABLE
  SECURITY INVOKER
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.school_id', true), '')::uuid $$;

REVOKE ALL ON FUNCTION app.current_school_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_school_id() TO spike_app;

-- Tabela global (ADR D2): sem school_id e sem RLS.
CREATE TABLE public.spike_school (
  id uuid PRIMARY KEY
);

-- Tabelas de negócio (ADR D8): school_id NOT NULL, unique (school_id, id), FK composta.
CREATE TABLE public.spike_class (
  id        uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES public.spike_school (id),
  name      text NOT NULL,
  CONSTRAINT spike_class_school_id_id_key UNIQUE (school_id, id)
);
CREATE INDEX spike_class_school_id_name_idx ON public.spike_class (school_id, name);

CREATE TABLE public.spike_student (
  id        uuid PRIMARY KEY,
  school_id uuid NOT NULL,
  class_id  uuid NOT NULL,
  name      text NOT NULL,
  CONSTRAINT spike_student_class_fkey
    FOREIGN KEY (school_id, class_id) REFERENCES public.spike_class (school_id, id)
);

-- Igual a spike_student, mas com FK simples: só demonstra a lacuna (AC-12).
CREATE TABLE public.spike_student_simple_fk (
  id        uuid PRIMARY KEY,
  school_id uuid NOT NULL,
  class_id  uuid NOT NULL,
  name      text NOT NULL,
  CONSTRAINT spike_student_simple_fk_class_fkey
    FOREIGN KEY (class_id) REFERENCES public.spike_class (id)
);

-- Cópia de spike_class sem RLS: só para o braço A do benchmark (D8). Acessível só ao dono.
CREATE TABLE public.spike_class_baseline (
  id        uuid PRIMARY KEY,
  school_id uuid NOT NULL,
  name      text NOT NULL,
  CONSTRAINT spike_class_baseline_school_id_id_key UNIQUE (school_id, id)
);
CREATE INDEX spike_class_baseline_school_id_name_idx ON public.spike_class_baseline (school_id, name);

-- RLS com FORCE e política tenant_isolation (USING + WITH CHECK) nas tabelas de negócio.
ALTER TABLE public.spike_class ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spike_class FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.spike_class
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());

ALTER TABLE public.spike_student ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spike_student FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.spike_student
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());

ALTER TABLE public.spike_student_simple_fk ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spike_student_simple_fk FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.spike_student_simple_fk
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());

-- Privilégios de spike_app: uso dos schemas, leitura da tabela global e DML nas de negócio.
GRANT USAGE ON SCHEMA public, app TO spike_app;
GRANT SELECT ON public.spike_school TO spike_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.spike_class, public.spike_student, public.spike_student_simple_fk
  TO spike_app;
