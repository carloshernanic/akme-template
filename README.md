# akme-template

Template para construir, validar e publicar uma ontologia e uma camada semântica sobre uma base de dados, com um agente de IA propondo e uma pessoa decidindo.

- **O agente propõe.** Ele lê os seus dados e documentos e propõe casos de uso, perguntas de competência, classes, relações e mapeamentos, sempre citando a fonte.
- **Você decide.** Cada proposta aparece numa página local, com a evidência ao lado. Nada entra na ontologia sem o nome de quem aprovou.
- **A ontologia é texto versionado.** Ela vive em `ontology/` e vai para o git. Snowflake, Databricks, Postgres, Neo4j e pastas locais são apenas entradas e alvos de publicação.

O método segue LOT + NeOn. Funciona com qualquer agente que fale MCP; o projeto já vem configurado para Claude Code, Codex, Cursor e Antigravity.

Quer entender melhor o assunto antes de começar? Leia o [guia do projeto](https://akme-project.vercel.app/).

## Sumário

- [Começo rápido](#começo-rápido)
- [Passo a passo](#passo-a-passo)
  - [1. Prepare o ambiente](#1-prepare-o-ambiente)
  - [2. Aponte para os dados](#2-aponte-para-os-dados)
  - [3. Abra o seu agente](#3-abra-o-seu-agente)
  - [4. Escolha quem decide](#4-escolha-quem-decide)
  - [5. Acompanhe as seis etapas](#5-acompanhe-as-seis-etapas)
- [Exportar para o Neo4j](#exportar-para-o-neo4j)
- [Referência](#referência)
- [Problemas comuns](#problemas-comuns)
- [Demo](#demo)
- [Desenvolvimento](#desenvolvimento)

## Começo rápido

Com Python 3.11+, [uv](https://docs.astral.sh/uv/) e um dos agentes instalados, e os seus arquivos (`.csv`, `.xlsx`, `.pdf`...) na pasta `data/`:

```bash
uv sync --inexact --extra office --extra pdf
uv run akme init
uv run akme connect
```

Abra o agente na pasta do projeto (`claude`, `codex`, `agy` ou o Cursor), autorize o servidor MCP `akme` ([como fazer em cada agente](#3-abra-o-seu-agente)) e peça:

> vamos criar a ontologia

O agente abre a página de revisão em `http://127.0.0.1:8765` e conduz o resto. Para usar um banco de dados em vez de arquivos, ou para os detalhes de cada passo, siga o passo a passo abaixo.

## Passo a passo

### 1. Prepare o ambiente

Requisitos:

- Python 3.11+
- [uv](https://docs.astral.sh/uv/)
- um agente com MCP: Claude Code, Codex, Cursor ou Antigravity

Instale as dependências:

```bash
uv sync --inexact
```

Instale também o extra de cada formato ou banco que quiser conectar:

| Fonte | Comando |
|---|---|
| `.xlsx`, `.docx`, `.pptx` | `uv sync --inexact --extra office` |
| `.pdf` | `uv sync --inexact --extra pdf` |
| Postgres | `uv sync --inexact --extra postgres` |
| Snowflake | `uv sync --inexact --extra snowflake` |
| Databricks | `uv sync --inexact --extra databricks` |
| Neo4j | `uv sync --inexact --extra neo4j` |

Dá para instalar vários de uma vez, por exemplo `uv sync --inexact --extra office --extra pdf`.

> **Use sempre o `--inexact`.** Sem ele, o `uv sync` remove os extras que não estão no comando: instalar o do Neo4j apagaria o do PDF, por exemplo.

### 2. Aponte para os dados

Escolha um dos dois caminhos.

**Arquivos (pasta local).** Coloque planilhas e documentos em `data/` (pode ter subpastas; o git ignora o conteúdo dessa pasta) e rode:

```bash
uv run akme init
```

Aceita `.csv` e `.xlsx` (cada aba vira uma fonte) e documentos `.md`, `.txt`, `.pdf`, `.docx` e `.pptx`, lidos por página ou slide. Formatos antigos (`.xls`, `.doc`, `.ppt`) precisam ser salvos no formato novo.

**Banco de dados.** Copie o modelo de credenciais e preencha só o bloco do seu banco; o arquivo explica cada variável e dá um exemplo:

```bash
cp .env.example .env
```

Depois rode o `init` com o banco escolhido:

| Banco | Comando | Variáveis no `.env` |
|---|---|---|
| Postgres | `uv run akme init --adapter postgres` | `AKME_PG_DSN` |
| Snowflake | `uv run akme init --adapter snowflake` | `AKME_SNOWFLAKE_*` |
| Databricks | `uv run akme init --adapter databricks` | `AKME_DATABRICKS_*` |

No Databricks, o `init` também lista os catálogos, schemas e tabelas que o seu token enxerga.

**Nos dois caminhos**, confira se a conexão enxerga as fontes:

```bash
uv run akme connect
```

O `init` cria o `akme.yml` (configuração local, que não vai para o git) e sobrescreve o que já existir: rodar o `init` de novo troca a fonte de dados do projeto. Nunca commite `data/`, `akme.yml` nem `.env`.

### 3. Abra o seu agente

O servidor MCP `akme` já vem configurado no projeto para os quatro agentes; você não precisa instalar nem subir nada à mão. São três passos, na pasta do projeto:

1. **Abra o agente.**
2. **Autorize o servidor `akme`.** Por segurança, cada agente pede uma confirmação antes de usar um servidor que veio junto com o projeto.
3. **Confira se ele está ativo** antes de pedir qualquer coisa.

| Agente | 1. Abra | 2. Autorize | 3. Confira |
|---|---|---|---|
| **Claude Code** | `claude` | Aceite quando ele perguntar se pode usar o servidor MCP deste projeto | Digite `/mcp`: o `akme` aparece como conectado |
| **Codex** | `codex` | Aceite quando ele perguntar se confia nesta pasta; sem isso, o Codex ignora a configuração do projeto | Digite `/mcp`: o `akme` aparece na lista |
| **Cursor** | Abra a pasta no Cursor | Em Settings > Tools & MCP, ligue o `akme` | Na mesma tela, o `akme` fica com o indicador verde |
| **Antigravity** | `agy` | Nada a fazer: ele lê a configuração da pasta. Se pedir para confiar nela, aceite | Digite `/mcp`: o `akme` aparece na lista |

Se o `akme` não aparecer no passo 3, veja [Problemas comuns](#problemas-comuns).

Com o servidor ativo, peça, por exemplo:

> vamos criar a ontologia

A skill `akme` carrega sozinha e o agente conduz o resto.

<details>
<summary>Onde está a configuração de cada agente</summary>

| Agente | Servidor MCP | Skill |
|---|---|---|
| Claude Code | `.mcp.json` | `.claude/skills/akme/` |
| Codex | `.codex/config.toml` | `.agents/skills/akme/` |
| Cursor | `.cursor/mcp.json` | `.agents/skills/akme/` |
| Antigravity | `.agents/mcp_config.json` | `.agents/skills/akme/` |

Em todos, o servidor é o mesmo comando (`uv run akme serve`), as instruções do projeto estão em `AGENTS.md` e a skill aponta para o `SKILL.md`.

</details>

Já na primeira etapa o agente abre a página de revisão em `http://127.0.0.1:8765`. Lá cada proposta aparece com a evidência e com o que o dado mostra, e você aceita, ajusta ou rejeita. Quando você salva, o agente segue sozinho. O painel no topo da página diz o que o agente está fazendo e quando é a sua vez.

### 4. Escolha quem decide

Antes de tudo, o agente pergunta quem decide as propostas:

- **Você (modo humano, padrão):** o agente propõe e você decide cada proposta na página.
- **A IA (modo automático):** a IA aceita, ajusta ou rejeita cada proposta e aplica em seu nome, com a assinatura "IA (modo automático, autorizado por NOME)" no changelog. Você revisa no fim. Publicar no alvo continua exigindo a sua confirmação.

A escolha fica em `ontology/decision_mode.yml` e pode ser trocada a qualquer momento, pedindo ao agente.

### 5. Acompanhe as seis etapas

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

## Exportar para o Neo4j

A carga no Neo4j é sempre feita por você, pela página ou pelo terminal; o agente não carrega.

Instale o extra uma vez:

```bash
uv sync --inexact --extra neo4j
```

**Pela página.** O passo "Neo4j" da página (`uv run akme review`) guia a exportação em quatro passos: conectar à sua instância, conferir a prévia, carregar e ver o grafo.

**Pela CLI:**

1. Suba a instância (Neo4j Desktop, Aura ou Docker) e preencha o bloco do Neo4j no `.env`:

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

O passo a passo completo, as opções do `.env` e a tabela de erros estão em [`reports/docs_exp_neo4j/README.md`](reports/docs_exp_neo4j/README.md).

## Referência

### Comandos

O agente roda estes passos por você; use direto quando quiser. Estão na ordem em que aparecem no fluxo:

| Comando | O que faz |
|---|---|
| `uv run akme init` | Cria o `akme.yml` apontando para os dados (`--adapter` escolhe o banco) |
| `uv run akme connect` | Testa a conexão e lista fontes e documentos |
| `uv run akme profile` | Perfila as fontes (colunas, tipos, nulos, chaves candidatas) |
| `uv run akme review` | Serve a página de revisão em `http://127.0.0.1:8765` (`--port` troca a porta; `--background` sobe e devolve a URL) |
| `uv run akme stage` | Etapa atual, o que falta e o próximo passo |
| `uv run akme pending` | Lista as propostas aguardando decisão |
| `uv run akme apply --all-reviewed --approved-by NOME` | Aplica as propostas já decididas |
| `uv run akme validate` | Verificação formal da ontologia |
| `uv run akme eval` | Testa a ontologia com as CQs reservadas |
| `uv run akme export` | Gera os dados da página e os arquivos de exportação |
| `uv run akme publish --target ALVO` | Publica em `yaml`, `snowflake`, `databricks`, `rdf` ou `neo4j`. É dry-run por padrão; `--no-dry-run` executa no alvo, o que é irreversível |
| `uv run akme reset` | Apaga a ontologia atual para começar outra do zero (pede confirmação e guarda uma cópia em `backups/`) |
| `uv run akme serve` | Sobe o servidor MCP; normalmente quem roda é o agente |

### Onde fica cada coisa

| Caminho | O que tem |
|---|---|
| `ontology/` | A ontologia (`schema.ttl`, `content.yml`, `manifest.yml`), o histórico (`changelog.yml`) e as propostas aguardando decisão (`pending/`) |
| `validation/questions.yml` | As CQs reservadas que o `eval` usa como teste |
| `docs/` | A página de revisão e as saídas do `export`; `docs/publish/` guarda os artefatos de publicação |
| `data/` | Os seus arquivos de dados e documentos (fora do git) |
| `akme.yml` e `.env` | Configuração local e credenciais (fora do git) |
| `SKILL.md` e `AGENTS.md` | O que o agente segue: as regras e as seis etapas, e as instruções do projeto |

### Recursos que só existem no Claude Code

O fluxo completo funciona em qualquer um dos agentes. O Claude Code é o recomendado e tem três recursos a mais:

- **Modo canal (experimental):** a conversa com o agente acontece na própria página, sem voltar ao terminal. Abra o Claude Code com `claude --dangerously-load-development-channels server:akme` e a página com `uv run akme review`; o painel "Conversa" passa a falar com a sessão. A flag mostra um aviso de "desenvolvimento local" porque o canal do akme não está na lista aprovada da Anthropic.
- **Formulário de "quem decide":** a pergunta do passo 4 aparece como formulário. Nos outros agentes, ela vem no chat.
- **Agentes de pesquisa** (em `.claude/agents/`), que podem ser rodados de novo pedindo "rode o agente observador-oeg" ou "rode o agente pesquisador-lot-neon":
  - `pesquisador-lot-neon`: lê `docs/research/sources/neon-lot.pdf` e regenera `docs/research/lot-neon.md`, a base do `SKILL.md`.
  - `observador-oeg`: varre `github.com/oeg-upm` com `gh` e gera `docs/research/oeg-upm-AAAA-MM-DD.md` com o que mudou desde a última rodada.

## Problemas comuns

| O que aparece | O que fazer |
|---|---|
| O `akme` não aparece no agente | Confira o passo 2 de [Abra o seu agente](#3-abra-o-seu-agente): no Codex, a pasta precisa estar marcada como confiável; no Cursor, o `akme` precisa estar ligado em Settings > Tools & MCP. Depois feche o agente por completo e abra de novo, na pasta do projeto |
| As tools do `akme` continuam antigas depois de mudar o servidor | Reinicie o MCP: no Claude Code, `/mcp`; no Codex e no Antigravity, abra uma sessão nova; no Cursor, feche e abra de novo |
| `o adapter precisa do pacote ...` | Falta o extra daquele banco ou formato. Instale com `uv sync --inexact --extra NOME` |
| Um formato ou banco parou de funcionar depois de um `uv sync` | Um `uv sync` sem `--inexact` removeu os extras que não estavam no comando. Instale de novo, com `--inexact` |
| `Invalid access token` no Databricks | O token do `.env` venceu ou é de outro workspace. Gere outro em Settings > Developer > Access tokens |
| O Databricks não responde | Confira se o SQL Warehouse está ligado. O limite de espera é a opção `timeout` do `akme.yml`, em segundos |
| `inventario do Databricks nao gerado: credenciais vazias` | Preencha o bloco do Databricks no `.env` e rode `uv run akme init --adapter databricks` de novo |
| Aviso `VIRTUAL_ENV ... does not match` | É inofensivo: há outro ambiente virtual ativo no terminal e o `uv` usa o do projeto. Para sumir, rode `deactivate` |
| A página mostra uma ontologia antiga ou de outro projeto | Há outro `akme review` rodando na mesma porta. Encerre-o e suba de novo, ou use `--port` |

## Demo

A demo usa dados fictícios de `examples/local_demo/` e uma cópia própria da ontologia, sem tocar em `ontology/`. Serve só para conhecer a ferramenta.

> **Não use estes comandos num projeto real:** o `init --demo` aponta o `akme.yml` para os dados de exemplo.

```bash
uv sync --inexact --extra dev
uv run akme init --demo
uv run akme demo
uv run akme review
```

Para voltar a um projeto real depois, rode `uv run akme init` de novo (sem `--demo`).

## Desenvolvimento

Instale com as dependências de teste e rode a suíte (leva alguns minutos):

```bash
uv sync --inexact --extra dev
uv run pytest -q
```

A estrutura do código, as convenções e os cuidados estão em [`AGENTS.md`](AGENTS.md). A fonte da página fica em `akme/static/`; os arquivos de `docs/` são cópias geradas pelo `akme export`.

### Como adicionar um adapter

1. Crie `akme/adapters/<nome>.py` com uma classe que herda de `Adapter` (ou `SqlAdapter`) e implementa `list_sources()`, `read_schema(source)`, `read_sample(source, n)` e, se houver documentos, `read_docs()`.
2. Importe dependências pesadas dentro de `connect()` usando `require("pacote", "extra")` para que a ausência do extra gere mensagem clara.
3. Registre em `ADAPTERS` em `akme/adapters/__init__.py` e adicione o extra em `pyproject.toml`.
4. Adicione as opções padrão em `akme init` (`akme/cli.py`) e um teste em `tests/`.
