# Inventário de ferramentas do CI

Tudo o que os workflows baixam e executam, com versão fixa e origem. Decisões em D2, D5, D6, D8, D9 e D10 do design da change `ci-foundation`. Levantado em 2026-12-28.

## Actions (por SHA completo)

| Action | Versão | SHA | Origem |
|---|---|---|---|
| `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` | [release](https://github.com/actions/checkout/releases/tag/v7.0.1) |
| `actions/setup-node` | v7.2.0 | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` | [release](https://github.com/actions/setup-node/releases/tag/v7.2.0) |
| `github/codeql-action` (`init`, `analyze`) | v4.39.7 | `536ab0cf61cdc964bbc218ac93b5274e7c297b2c` | [release](https://github.com/github/codeql-action/releases/tag/v4.39.7) |

## Imagens (por digest)

| Imagem | Versão | Digest | Origem |
|---|---|---|---|
| `zricethezav/gitleaks` | v8.30.1 | `sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f` | [release](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1), Docker Hub; mesmo digest em `ghcr.io/gitleaks/gitleaks` |
| `ghcr.io/zizmorcore/zizmor` | 1.33.1 | `sha256:ecd3ffe6158de1322e05a044ed43749bee12b1dccb7e1a7859bc6ac4b2a1c516` | [release](https://github.com/zizmorcore/zizmor/releases/tag/v1.33.1), GitHub Container Registry |

## Pacotes npm executados por `npx` (versão exata)

| Pacote | Versão | Uso | Origem |
|---|---|---|---|
| `@fission-ai/openspec` | 2.4.1 | job `openspec` | [npm](https://www.npmjs.com/package/@fission-ai/openspec/v/2.4.1) |
| `semver` | 7.8.6 | `.nvmrc` contra `engines.node`, job `workflow-lint` | [npm](https://www.npmjs.com/package/semver/v/7.8.6) |

O `npx` fixa o pacote, mas não as dependências transitivas dele.

## Runtime

A versão do Node vem só do `.nvmrc`. O npm é o que acompanha essa versão do Node.

## Atualização

- **Actions:** PR semanal do Dependabot. Atualize esta tabela no mesmo PR.
- **Imagens, pacotes de `npx` e `.nvmrc`:** PR manual, porque o Dependabot não cobre versões dentro de `run:`. Mude o workflow e esta tabela juntos.
- **Verificação:** o zizmor recusa action sem SHA completo. O restante é conferido na revisão do PR.

## Cache

- Só os jobs `api` e `web` usam cache: os downloads do npm, com chave pelo lockfile da app.
- Job com permissão de escrita não usa cache. No CodeQL, isso exige desligar três caches: `trap-caching`, `dependency-caching` e o de overlay (`CODEQL_OVERLAY_DATABASE_MODE: none`).
