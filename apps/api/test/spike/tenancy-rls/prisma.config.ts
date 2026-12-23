// Config do Prisma CLI só para gerar o cliente da prova tenancy-rls-spike.
// Não substitui o prisma7.config.ts de produção e não define datasource:
// a prova nunca roda migrations (o DDL vem de setup.sql).
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
});
