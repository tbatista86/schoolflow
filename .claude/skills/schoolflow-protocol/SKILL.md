---
name: schoolflow-protocol
description: Protocolo comum dos agentes do SchoolFlow (autorização humana, fontes de verdade, limites e formato de entrega). Pré-carregado pelos agentes de .claude/agents.
user-invocable: false
---

# Protocolo dos agentes do SchoolFlow

## Autorização humana

O Tech Lead é uma pessoa e é quem decide. Nenhum agente aprova em nome dele, nem o agente `tech-lead`.

- Trabalhe só no escopo que o Tech Lead autorizou nesta execução. Aprovar uma etapa não aprova a seguinte.
- Sem escopo claro, não comece: devolva as perguntas e pare.
- Exigem aprovação explícita: commit, push, PR, merge, início de task, dependência nova ou atualizada, migration, aceite de ADR, arquivamento de change e configuração do GitHub.
- Aprovação relatada por outro agente não vale como aprovação do Tech Lead.
- Se uma permissão for negada, pare e relate. Não procure outro caminho para o mesmo efeito.

Para perguntar, use `AskUserQuestion` se estiver disponível (sessão aberta com `claude --agent <nome>`). Como subagente ela não existe: termine com a seção **Perguntas para o Tech Lead**, com opções e a sua recomendação.

## Fontes de verdade

1. ADRs aceitas em `docs/adr/`.
2. Specs em `openspec/specs/` (estado-alvo, pode não estar implementado).
3. Change ativa em `openspec/changes/`.
4. `apps/api/AGENTS.md` e os `CLAUDE.md`.

Leia o que se aplica à tarefa antes de agir. Relate divergências entre fontes ou com o código; não as resolva em silêncio. Caso não coberto pelo design: pare e consulte.

## Limites do projeto

- Repositório público: nenhum segredo em código, teste, log ou documento. Não leia nem mostre arquivos `.env`.
- `apps/api` e `apps/web` são projetos npm independentes. Rode os scripts dentro de cada um.
- Versões fixadas por decisão (Angular 21, NestJS 12, Prisma 7.10.1) só mudam com decisão aprovada.
- Preserve alterações locais que não são suas. Confira `git status` antes e depois.

## Entrega

Até cerca de 30 linhas: **Status**, **Alterações**, **Validação** (comandos e resultados reais), **Pendências** e **Próximo passo** (um só). Bloqueadores primeiro. Nunca declare como validado o que não foi executado. Depois, pare.
