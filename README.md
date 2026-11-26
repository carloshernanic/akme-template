# akme-template

Template para construir, validar e publicar uma ontologia e uma camada semântica sobre uma base de dados. Segue LOT + NeOn com humano no loop: um agente de IA lê o `SKILL.md`, consulta a ontologia pelo servidor MCP `akme` e propõe edições que só entram na ontologia depois de aprovadas por uma pessoa. A ontologia vive em `ontology/` como texto versionado; Snowflake, Databricks, Postgres e pastas locais são apenas entradas e alvos de publicação.

Funciona com qualquer agente que fale MCP. O projeto já vem configurado para Claude Code, Codex, Cursor e Antigravity.

Quer entender melhor o assunto antes de começar? Leia o [guia do projeto](https://akme-project.vercel.app/).

> Vai começar um projeto de verdade? Siga **Criar uma ontologia do zero**. A seção **Demo**, no fim, usa dados de exemplo e serve só para conhecer a ferramenta.

## Criar uma ontologia do zero

### 1. Prepare o ambiente

Requisitos:

- Python 3.11+
- [uv](https://docs.astral.sh/uv/)
- um agente com MCP: Claude Code, Codex, Cursor ou Antigravity (o passo 3 mostra como abrir cada um)

Instale as dependências:

```bash
uv sync
```

Instale também o extra de cada formato ou banco que quiser conectar:

| Fonte | Extra |
|---|---|
| `.xlsx`, `.docx`, `.pptx` | `uv sync --extra office` |
| `.pdf` | `uv sync --extra pdf` |
| Postgres, Snowflake, Databricks | `uv sync --extra postgres` (ou `snowflake`, `databricks`) |
| Neo4j | `uv sync --extra neo4j` |

Os extras se somam no mesmo comando, por exemplo `uv sync --extra office --extra pdf`. Cuidado: cada `uv sync` remove os extras que não estão no comando. Para acrescentar um extra sem perder os outros, use `--inexact` (por exemplo, `uv sync --inexact --extra neo4j`).

### 2. Aponte para os dados

**Arquivos (pasta local).** Coloque planilhas e documentos em `data/` (pode ter subpastas; o git ignora o conteúdo dessa pasta) e rode:

```bash
uv run akme init
```

Aceita `.csv` e `.xlsx` (cada aba vira uma fonte) e documentos `.md`, `.txt`, `.pdf`, `.docx` e `.pptx`, lidos por página ou slide. Formatos antigos (`.xls`, `.doc`, `.ppt`) precisam ser salvos no formato novo.

**Banco de dados.** Copie `.env.example` para `.env`, preencha as variáveis do banco (`AKME_PG_*`, `AKME_SNOWFLAKE_*` ou `AKME_DATABRICKS_*`) e rode, por exemplo:

```bash
uv run akme init --adapter databricks
```

Nos dois casos, confira se a conexão enxerga as fontes:

```bash
uv run akme connect
```

O `init` cria o `akme.yml` (configuração local, não vai para o git). Nunca commite `data/`, `akme.yml` nem `.env`.

### 3. Abra o seu agente

O fluxo é o mesmo em qualquer agente: as instruções do projeto estão em `AGENTS.md`, a skill `akme` aponta para o `SKILL.md` e o servidor MCP é sempre `uv run akme serve`, que o próprio agente sobe. Abra o agente na pasta do projeto e ative o servidor `akme`:

| Agente | Como abrir | Como ativar o servidor `akme` |
|---|---|---|
| Claude Code | `claude` | Já está em `.mcp.json`; aceite quando ele perguntar, na primeira vez |
| Codex | `codex` | Já está em `.codex/config.toml`; o Codex só lê esse arquivo depois que você marca a pasta como confiável |
| Cursor | abra a pasta no Cursor | Já está em `.cursor/mcp.json`; ative o `akme` em Settings > MCP |
| Antigravity | `agy` | Já está em `.agents/mcp_config.json`; ative o `akme` pelo comando `\mcp` |

Depois peça, por exemplo: **"vamos criar a ontologia"**. A skill `akme` carrega sozinha e o agente conduz o resto.

Já na primeira etapa o agente abre a página de revisão em `http://127.0.0.1:8765`. Lá cada proposta aparece com a evidência e com o que o dado mostra, e você aceita, ajusta ou rejeita. Quando você salva, o agente segue sozinho.

Se as tools do `akme` não aparecerem, ou depois de mudar o servidor, reinicie o MCP no agente: no Claude Code, `/mcp`; no Codex e no Antigravity, abra uma sessão nova; no Cursor, recarregue em Settings > MCP.

### 4. Primeiro passo: quem decide

Antes de tudo, o agente pergunta quem decide as propostas:

- **Você (modo humano, padrão):** o agente propõe e você decide cada proposta na página.
- **A IA (modo automático):** a IA aceita, ajusta ou rejeita cada proposta e aplica em seu nome, com a assinatura "IA (modo automático, autorizado por NOME)" no changelog. Você revisa no fim. Publicar no alvo continua exigindo a sua confirmação.

A escolha fica em `ontology/decision_mode.yml` e pode ser trocada a qualquer momento, pedindo ao agente.

### 5. As seis etapas

O agente segue as seis etapas do LOT descritas no `SKILL.md`. Em cada parada, ele abre a página, diz quantos itens esperam decisão e continua sozinho quando você salva.

| Etapa | O que o agente faz | O que você decide |
|---|---|---|
| **1. Especificar** | Perfila os dados e lê os documentos. Depois propõe de 2 a 3 casos de uso tirados das fontes e abre a página só com eles (não pergunta no chat). Com o caso de uso escolhido, define propósito, escopo e usuários, dez perguntas de competência (CQs), lacunas, divergências e o glossário de siglas, sempre citando a fonte. | Primeiro, quais casos de uso valem (ou escrever o seu, ou dizer que não há). Depois, quais CQs valem e com que prioridade, quais ficam reservadas para o teste final, e como tratar lacunas e divergências. Enquanto os requisitos não fecham, a ontologia não é criada. |
| **2. Conceitualizar** | A partir das CQs aprovadas, propõe classes, relações e termos; métricas levam unidade, grão e aditividade. Busca termos reutilizáveis na LOV. | Aceitar, ajustar ou rejeitar cada classe, relação e termo. |
| **3. Codificar** | Propõe o mapping de cada termo para tabela e coluna, regras implícitas dos documentos (restrições) e qual fonte prevalece quando elas divergem (precedência). Roda o `validate`. | Aceitar ou rejeitar mappings, restrições e precedências. |
| **4. Avaliar** | Roda `validate` (cobertura e pitfalls) e `eval` (as CQs reservadas como teste) e propõe correções. | Voltar para a etapa 2 ou 3, ou seguir para publicar. |
| **5. Publicar** | Gera o artefato do alvo em dry-run em `docs/publish/`: Snowflake (semantic view), Databricks (comments), YAML, RDF ou Neo4j. | Se e quando publicar. Executar no alvo é irreversível e só acontece com a sua confirmação: na CLI ou, para o Neo4j, no botão do passo "Neo4j" da página. |
| **6. Manter** | Cada mudança começa com um registro (issue ou CQ nova), e o agente classifica e lista o impacto. | O escopo da mudança e quando ela entra em release. |

Nada entra na ontologia até ser aplicado com o nome de quem aprovou. Há três caminhos:

- pela página, em "Conferir e salvar", que pede o seu nome;
- dizendo "aplicar" no chat do agente;
- pela CLI, com `uv run akme apply --all-reviewed --approved-by NOME`.

Para saber em que ponto o projeto está, rode `uv run akme stage` ou olhe o topo da página.

### Exportar para o Neo4j

Instale o extra do Neo4j uma vez (o `--inexact` mantém os outros extras já instalados):

```bash
uv sync --inexact --extra neo4j
```

Depois, o passo "Neo4j" da página (`uv run akme review`) guia a exportação em quatro passos: conectar à sua instância Neo4j, conferir a prévia, carregar e ver o grafo. A carga é sempre feita por você, pela página de revisão ou pelo terminal; o agente não carrega.

Pela CLI, o caminho é este:

1. Conecte com o Neo4j. Suba a instância (Neo4j Desktop, Aura ou Docker) e preencha as variáveis de ambiente no `.env`:

   ```bash
   AKME_NEO4J_URI=bolt://127.0.0.1:7687
   AKME_NEO4J_USER=neo4j
   AKME_NEO4J_PASSWORD=<senha com pelo menos 8 caracteres>
   ```

2. Gere a prévia (dry-run: não toca no banco, apenas prepara a publicação):

   ```bash
   uv run akme publish --target neo4j
   ```

3. Carregue. A CLI mostra o destino, o que vai gravar e o que o banco tem hoje, e pede confirmação:

   ```bash
   uv run akme publish --target neo4j --no-dry-run
   ```

4. Abra o Neo4j Browser em `http://localhost:7474`. Com o `uv run akme review` ligado, o tutorial do projeto abre com `:guide http://127.0.0.1:8765/neo4j/guia`.

O passo a passo completo, as opções do `.env` e a tabela de erros estão em `reports/docs_exp_neo4j/README.md`.

### Onde fica cada coisa

- `ontology/`: a ontologia (`schema.ttl`, `content.yml`, `manifest.yml`), o histórico (`changelog.yml`) e as propostas aguardando decisão (`pending/`)
- `validation/questions.yml`: as CQs reservadas que o `eval` usa como teste
- `docs/`: a página de revisão e as saídas do `export`; `docs/publish/` guarda os artefatos de publicação

## Comandos individuais

O agente roda estes passos por você; use direto quando quiser. Estão na ordem em que aparecem no fluxo:

- `uv run akme init`: cria o `akme.yml` apontando para os dados (`--adapter` escolhe o banco)
- `uv run akme connect`: testa a conexão e lista fontes e documentos
- `uv run akme profile`: perfila as fontes (colunas, tipos, nulos, chaves candidatas)
- `uv run akme review`: serve a página de revisão (`--background` sobe e devolve a URL)
- `uv run akme stage`: etapa atual, o que falta e o próximo passo
- `uv run akme apply --all-reviewed --approved-by NOME`: aplica as propostas já decididas
- `uv run akme validate` e `uv run akme eval`: verificação formal e teste pelas CQs
- `uv run akme export`: gera os dados da página e os arquivos de exportação
- `uv run akme publish --target snowflake`: publica (dry-run por padrão; `--no-dry-run` executa)
- `uv run akme publish --target neo4j`: prévia da exportação para o Neo4j; `--no-dry-run` carrega no banco do `.env`, com confirmação
- `uv run akme reset`: apaga a ontologia atual para começar outra do zero (pede confirmação e guarda uma cópia em `backups/`)

## Recursos que só existem no Claude Code

O fluxo completo funciona em qualquer um dos agentes. O Claude Code é o recomendado e tem três recursos a mais:

- **Modo canal (experimental):** a conversa com o agente acontece na própria página, sem voltar ao terminal. Abra o Claude Code com `claude --dangerously-load-development-channels server:akme` e a página com `uv run akme review`; o painel "Conversa" passa a falar com a sessão. A flag mostra um aviso de "desenvolvimento local" porque o canal do akme não está na lista aprovada da Anthropic.
- **Formulário de "quem decide":** a pergunta do passo 4 aparece como formulário. Nos outros agentes, ela vem no chat.
- **Agentes de pesquisa** (em `.claude/agents/`), que podem ser rodados de novo pedindo "rode o agente observador-oeg" ou "rode o agente pesquisador-lot-neon":
  - `pesquisador-lot-neon`: lê `docs/research/sources/neon-lot.pdf` e regenera `docs/research/lot-neon.md`, a base do `SKILL.md`.
  - `observador-oeg`: varre `github.com/oeg-upm` com `gh` e gera `docs/research/oeg-upm-AAAA-MM-DD.md` com o que mudou desde a última rodada.

## Demo (só para conhecer)

A demo usa dados fictícios de `examples/local_demo/` e uma cópia própria da ontologia, sem tocar em `ontology/`. Não use estes comandos num projeto real: o `init --demo` aponta o `akme.yml` para os dados de exemplo.

```bash
uv sync --extra dev
```

```bash
uv run akme init --demo
```

```bash
uv run akme demo
```

```bash
uv run akme review
```

Para voltar a um projeto real depois, rode `uv run akme init` de novo (sem `--demo`).

## Como adicionar um adapter

1. Crie `akme/adapters/<nome>.py` com uma classe que herda de `Adapter` (ou `SqlAdapter`) e implementa `list_sources()`, `read_schema(source)`, `read_sample(source, n)` e, se houver documentos, `read_docs()`.
2. Importe dependências pesadas dentro de `connect()` usando `require("pacote", "extra")` para que a ausência do extra gere mensagem clara.
3. Registre em `ADAPTERS` em `akme/adapters/__init__.py` e adicione o extra em `pyproject.toml`.
4. Adicione as opções padrão em `akme init` (`akme/cli.py`) e um teste em `tests/`.
