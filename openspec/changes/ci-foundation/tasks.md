# Tasks: ci-foundation

## 1. Runtime e instalação reproduzível

- [ ] 1.1 Criar `.nvmrc` na raiz com `24.21.0` (D2); verificar `node -v` local igual ao arquivo e `npx --yes semver@<exata> -r ">=20.19" 24.21.0` com saída 0.
- [ ] 1.2 Confirmar que `npm ci` passa em `apps/api` e `apps/web` sem alterar lockfiles; verificar com `git status` limpo após o comando.

## 2. Gates da API

- [ ] 2.1 Adicionar `format:check` (`prettier --check` com os globs do `format`) e corrigir arquivos divergentes; verificar `npm run format:check` com saída 0.
- [ ] 2.2 Criar `tsconfig.typecheck.json` (inclui `src/**` e `test/**`, exclui `test/spike/**`, `generated`, `dist`) e o script `typecheck` (D3); verificar: saída 0 sem o diretório `generated/`; falha ao inserir erro de tipo em `src/` e em `test/app.e2e-spec.ts`; nenhum erro reportado de `test/spike`.
- [ ] 2.3 Confirmar `lint`, `test`, `test:e2e` e `build` passando a partir de um clone limpo (`npm ci` + scripts), sem `prisma generate`; registrar os resultados no PR.

## 3. Gates da web

- [ ] 3.1 Adicionar `format:check` (`prettier --check "src/**/*.{ts,html,scss}"`) e corrigir divergências; verificar saída 0.
- [ ] 3.2 Adicionar `angular-eslint` na major 21 (`ng add angular-eslint@21`) e o script `lint`; verificar `npm run lint` com saída 0, major 21 no `package.json` e versão exata no lockfile.
- [ ] 3.3 Confirmar a flag de execução única com `npx ng test --help` e documentá-la no script ou no workflow; verificar que `npm test` com a flag termina sem modo watch.
- [ ] 3.4 Confirmar que `npm run build` falha ao ligar um template a uma propriedade inexistente; verificar localmente e reverter.

## 4. Política de vulnerabilidades (fail-closed)

- [ ] 4.1 Criar `security/vulnerability-policy.json` com limiar `high` e lista de exceções vazia (D7); verificar JSON válido.
- [ ] 4.2 Escrever os testes `node --test` com fixtures para cada caso de falha de D7 (achado alto sem exceção, exceção vencida, sem motivo, sem escopo, data inválida, > 90 dias, `recorded` no futuro, campo desconhecido, política ausente ou inválida, audit com erro ou saída inesperada, severidade desconhecida) e para o caminho feliz; verificar que falham antes do verificador existir.
- [ ] 4.3 Implementar `scripts/ci/vulnerability-policy.mjs` sem dependências externas; verificar todos os testes de 4.2 passando.
- [ ] 4.4 Rodar o verificador contra `npm audit --json` das duas apps; tratar achados altos/críticos (atualização ou exceção justificada com validade) até saída 0.

## 5. Workflows

- [ ] 5.1 Levantar os SHAs completos das actions (`checkout`, `setup-node`, `codeql-action`), o digest da imagem do gitleaks e as versões exatas de zizmor, `semver` e `@fission-ai/openspec@2.4.1`; registrar em `docs/architecture/ci-tools.md` com origem e versão legível.
- [ ] 5.2 Corrigir `secret-scan.yml`: `permissions: contents: read`, checkout por SHA com `persist-credentials: false`, gitleaks por digest; verificar o run verde no PR.
- [ ] 5.3 Criar `ci.yml` com jobs `api`, `web`, `openspec`, `vulnerability-policy`, `workflow-lint` (D1, D2, D5, D9, D10): `node-version-file: .nvmrc`, cache npm por lockfile, sem filtros de caminho nem `if:` de job, `permissions: contents: read`; verificar todos os checks verdes no PR.
- [ ] 5.4 Criar `codeql.yml` (D8) com `security-events: write` só no job de análise e sem cache; verificar análise concluída na aba de code scanning.
- [ ] 5.5 Configurar o zizmor no job `workflow-lint` exigindo SHA completo para todas as actions; verificar que passa nos workflows atuais.
- [ ] 5.6 Criar `.github/dependabot.yml` (D12); verificar ausência de erro de configuração na aba Dependabot do repositório.

## 6. Inventário de checks e ruleset

- [ ] 6.1 Criar `docs/architecture/ci-gates.md` com os nomes exatos dos checks obrigatórios, o que verificam, a change de origem, a regra de remoção, os gates futuros e o procedimento de ativação e rollback de D11; verificar que os nomes coincidem com os checks exibidos no PR.
- [ ] 6.2 Criar `docs/architecture/main-ruleset.json` (D11); verificar que os checks listados coincidem com o inventário e que a lista de bypass está vazia.
- [ ] 6.3 Atualizar a seção de segurança/CI do `README.md` com os gates e o link do inventário; verificar links.

## 7. Demonstração dos critérios de conclusão

- [ ] 7.1 PR de teste com erro de template: gate da web falha.
- [ ] 7.2 PR de teste com segredo falso adicionado e removido em commit posterior: gitleaks falha.
- [ ] 7.3 PR de teste com exceção vencida e com exceção > 90 dias: gate de política falha nos dois casos.
- [ ] 7.4 PR de teste com action por tag: zizmor falha.
- [ ] 7.5 PR de fork: gates rodam sem segredos e com token somente leitura, após aprovação do mantenedor.
- [ ] 7.6 PR só de documentação: todos os checks obrigatórios reportam status final.
- [ ] 7.7 Fechar os PRs de teste sem merge e registrar links e resultados no PR da change.

## 8. Ativação (Tech Lead)

- [ ] 8.1 Configurar token padrão somente leitura e aprovação para contribuidores externos de primeira vez; verificar em Settings > Actions.
- [ ] 8.2 Criar o ruleset a partir de `main-ruleset.json` conforme D11; verificar com `gh api repos/{owner}/{repo}/rulesets/<id>` checks e bypass iguais ao arquivo e ao inventário.
- [ ] 8.3 Tentar push direto de teste na `main`; verificar recusa e registrar no PR.

## Workflow follow-up

- Revisão e merge do PR da change pelo Tech Lead, já sob o ruleset.
- Arquivamento da change (`openspec archive ci-foundation`) após o merge, com sincronização do delta para `openspec/specs/ci-quality-gates/`.
