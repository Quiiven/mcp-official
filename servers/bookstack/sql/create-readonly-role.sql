-- Rol de solo lectura para el MCP de BookStack.
-- Ejecutar como superusuario o dueño de la base. Cambia la contraseña y el nombre de la base.
-- El rol solo puede leer (SELECT) tres tablas; nada más.

CREATE ROLE mcp_readonly WITH LOGIN PASSWORD 'CAMBIAR_ESTA_CLAVE';
ALTER ROLE mcp_readonly SET default_transaction_read_only = on;
ALTER ROLE mcp_readonly SET statement_timeout = '10s';

GRANT CONNECT ON DATABASE mi_base TO mcp_readonly;
GRANT USAGE ON SCHEMA public TO mcp_readonly;
GRANT SELECT ON TABLE
  public.qs_bookstack_books,
  public.qs_bookstack_chapters,
  public.qs_bookstack_pages
TO mcp_readonly;

-- ---------------------------------------------------------------------------
-- Si el rol ya existía con permisos más amplios (versión anterior de este script),
-- ejecuta también lo siguiente para dejarlo solo con las tres tablas:
-- ---------------------------------------------------------------------------
-- ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM mcp_readonly;
-- REVOKE ALL ON ALL TABLES IN SCHEMA public FROM mcp_readonly;
-- REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM mcp_readonly;
-- GRANT SELECT ON TABLE
--   public.qs_bookstack_books,
--   public.qs_bookstack_chapters,
--   public.qs_bookstack_pages
-- TO mcp_readonly;
--
-- Nota: ALTER DEFAULT PRIVILEGES se aplica por cada rol que crea tablas. Si se ejecutó
-- como otro rol, repítelo con: ALTER DEFAULT PRIVILEGES FOR ROLE <dueño> IN SCHEMA public ...
--
-- Comprobar que solo quedan las tres tablas:
-- SELECT table_schema, table_name, privilege_type
--   FROM information_schema.role_table_grants WHERE grantee = 'mcp_readonly';
