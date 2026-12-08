# Guia do Utilizador do ReevesAgents

[English](GUIDE.md) · [Deutsch](GUIDE.de.md) · [Français](GUIDE.fr.md) · [Español](GUIDE.es.md) · **Português** · [Italiano](GUIDE.it.md) · [Türkçe](GUIDE.tr.md) · [Русский](GUIDE.ru.md) · [简体中文](GUIDE.zh-Hans.md) · [العربية](GUIDE.ar.md)

Este guia acompanha-o desde uma instalação feita do zero até ao ponto em que
tem um agente a conduzir os restantes por si. Quando precisar de cada comando
e de cada opção, está tudo no [guia online](https://reevesagents.mertkayacs.com/pt/docs/).

## O que é o ReevesAgents

- Um espaço de trabalho livre e local onde os seus agentes de código de IA
  (Claude Code, Codex, Hermes, DeepSeek, Kimi, Gemini CLI, Antigravity CLI, Cline CLI, Crush,
  Goose, Kilo Code, Letta Code, Mistral Vibe, Grok Build, Kiro CLI,
  Factory Droid, Qoder CLI, Warp, Junie CLI, GitHub Copilot CLI, Cursor CLI,
  Rovo Dev CLI e outros) trabalham lado a lado na sua máquina.
- Um agente pode criar e conduzir os outros através do MCP. Por exemplo, uma
  sessão de Claude Code pode pôr agentes Codex e Claude Code a trabalhar em
  tarefas separadas.
- Também pode usar o ReevesAgents como um espaço de trabalho normal: crie os
  agentes que quiser e continue a adicionar mais com `reevesagents add`. Ficam
  lado a lado, e ninguém controla ninguém até optar pelo MCP.
- Assenta em cima das CLIs que já tem, por isso cada início de sessão fica
  onde sempre esteve. O ReevesAgents nunca guarda uma chave de API e nunca
  toca no tráfego dos seus modelos.
- Todo o estado dele é um punhado de JSON em `~/.reeves`. Não há uma base de
  dados para manter nem um Docker para descarregar, e nada fica a correr em
  segundo plano.

## Antes de começar

- macOS, Linux ou Windows 10 1809+ (o Windows nativo roda pelo runtime winmux (ConPTY) embutido; WSL também serve).
- Node.js 22.12 ou mais recente.
- tmux 3.0 ou mais recente (não é necessário no Windows nativo; o winmux vem com o reevesagents).
- Pelo menos uma CLI de fornecedor instalada e com sessão iniciada: Claude Code,
  Codex, OpenCode, Hermes, Kimi, DeepSeek, Pi, Qwen, Aider, Gemini CLI, Antigravity CLI,
  Cline CLI, Crush, Goose, Kilo Code, Letta Code, Mistral Vibe, Grok Build,
  Kiro CLI, Factory Droid, Qoder CLI, Warp, Junie CLI, GitHub Copilot CLI,
  Cursor CLI ou Rovo Dev CLI.

## Ferramentas

- Quatro ferramentas acompanham as CLIs de programação: Perplexity CLI (pesquisa
  na web), Google Colab CLI (ambientes de execução com CPU, GPU e TPU), Hugging Face CLI
  (modelos e conjuntos de dados no Hub) e Ollama (modelos locais e na nuvem). Os
  agentes executam-nas a partir da sua própria shell.
- `reevesagents tools` mostra quais estão instaladas e se tem a sessão iniciada
  (no Ollama: se o servidor responde), com a finalidade e um comando de exemplo
  de cada uma. Acrescente `--json` para scripts.
- Um agente com o MCP associado chama `list_tools` para obter a mesma lista.

## Instalar e verificar

- Instale-o com o Homebrew: `brew install mertkayacs/reevesagents/reevesagents`,
  ou globalmente com um gestor de pacotes de Node como o pnpm: `pnpm add -g reevesagents`
- Verifique a sua máquina: `reevesagents doctor` (verifica o Node, o tmux, a
  pasta de estado e que CLIs de fornecedor consegue ver).
- Lance-o: `reevesagents`
- Prefere npm, Yarn, Bun ou npx? Consulte [Instalação](https://reevesagents.mertkayacs.com/pt/docs/#install)
  no guia online.

## A sua primeira execução

A execução reproduzível mais rápida faz-se a partir da linha de comandos. Uma
execução tem um agente principal e os trabalhadores que quiser; cada agente
escreve-se como `provider[:nickname[:model]]`:

```sh
reevesagents spawn claude-code:lead codex:worker \
  --name "first run" \
  --prompt "Say hello and list the files in this folder."
```

- `claude-code:lead` é o principal e `codex:worker` é um trabalhador. Se não
  indicar nenhum agente, a execução assume `codex` por defeito.
- `--name` dá nome à execução, `--cwd` define a pasta de trabalho (por defeito,
  a pasta onde está) e `--prompt` é colado em cada agente.

Prefere um arranque visual? Execute `reevesagents` para a TUI ou
`reevesagents web` para a Web UI local e crie a execução a partir daí.

Não quer planear a equipa toda à partida? Crie um agente e faça crescer o
espaço de trabalho à medida que avança. O `add` junta-se à sua execução mais
recente, por isso não há nenhum id de execução para andar a copiar:

```sh
reevesagents spawn claude-code:lead
reevesagents add codex:worker
```

## Os cinco modos de utilização

Chega às mesmas execuções por cinco superfícies. Escolha a que servir o
momento:

- **TUI** (`reevesagents`): a aplicação de terminal onde a maioria das pessoas
  acaba por viver. Está tudo em menus, por isso as setas do teclado chegam.
- **Web UI** (`reevesagents web`): as mesmas execuções numa única página do
  browser, com uma vista em direto para dentro de qualquer agente. Nunca
  responde fora do loopback.
- **CLI** (`reevesagents spawn`, `runs`, `peek`, `open`, `stop`): para scripts,
  ou para os dias em que apetece mais escrever comandos do que andar em menus.
- **tmux**: é aqui que os agentes vivem de facto. Como cada um é uma CLI real
  no seu próprio painel, fechar a TUI ou a Web UI não interrompe ninguém.
- **Agent control** (`reevesagents attach <cli>`): o MCP opt-in que deixa um
  agente conduzir os restantes. A secção seguinte percorre-o passo a passo.

## Deixe um agente conduzir os restantes

Esta é a funcionalidade central, e fica desligada até ser você a ligá-la.

- Ligue-a com `reevesagents attach cc`, ou corra `reevesagents attach` sem
  argumentos para ligar todas as CLIs instaladas que a conseguem alojar. O
  ecrã **Agent control** da TUI e da Web UI faz exatamente o mesmo.
- `reevesagents hosts` mostra o ponto da situação: todas as CLIs da máquina e
  quais delas estão ligadas.
- Depois reinicie essa CLI uma vez, porque as ferramentas só são carregadas no
  arranque da sessão (isto é MCP puro e simples, a forma padrão de uma
  ferramenta de agente expor comandos a outra).
- A partir daí, o seu agente pode pôr um agente novo numa tarefa, escrever-lhe
  no prompt, ler o que ele anda a fazer e aprovar ou recusar o que ele pedir.

Um exemplo concreto: ligue o ReevesAgents ao Claude Code, reinicie-o e, de
dentro de uma sessão Claude Code, consegue criar um agente Codex numa issue e
um segundo agente Claude Code noutra, e depois observar e orientar ambos.

- As CLIs que hoje conseguem alojar isto: claude, codex, kimi, qwen, opencode,
  hermes, agy. O OpenCode liga-se da mesma forma, com `reevesagents attach opencode` ou com um simples `reevesagents attach`.
- Os trabalhadores não recebem estas ferramentas por defeito, por isso um
  trabalhador não consegue criar mais agentes. Para deixar um trabalhador
  conduzir os seus próprios subagentes, ligue o MCP também à CLI desse
  trabalhador.
- Para desligar mais tarde: `reevesagents detach cc`.

## Tarefas do dia a dia

- Veja o que está a correr: `reevesagents runs` (acrescente `--json` para scripts).
- Observe um agente sem sair da sua shell: `reevesagents peek <agent> -n 40`.
- Espere que um agente termine em vez de consultar repetidamente o seu estado: `reevesagents wait <agent> --timeout 300`
  aguarda até que o painel fique inativo e depois mostra as últimas linhas uma única vez.
  Códigos de saída: 0 inativo, 1 tempo de espera esgotado, 2 o fornecedor não tem um sinal
  fiável de atividade, 3 o agente ou o seu painel já não está disponível.
- Entre no painel tmux de um agente: `reevesagents open <agent>`.
- Pare uma execução inteira: `reevesagents stop <run> --yes`.
- Pare um único agente: `reevesagents kill <agent> --yes`.
- Veja o que os agentes estão a pedir: `reevesagents approvals`, depois
  `approve <id>` ou `deny <id>`.
- `stop` e `kill` terminam trabalho, e os comandos `delete` removem registos
  terminados. Todos eles se recusam a correr sem `--yes`.

## Manter o custo baixo

- Ponha um modelo barato ou gratuito à frente, a fazer de router, e deixe-o
  acordar o modelo caro só quando a tarefa realmente o merecer.
- Código de rotina e testes são exatamente aquilo para que os modelos mais
  baratos servem. Guarde o modelo grande para planear e desenhar, em vez de
  lhe pagar para escrever boilerplate.
- O que isto lhe custar é a faturação normal dos seus fornecedores. O
  ReevesAgents em si não acrescenta nada por cima.

## Quando algo parece errado

- Comece por `reevesagents doctor`, porque na maior parte das vezes ele
  diz-lhe logo qual é o problema: verifica o Node, o tmux, a pasta de estado e
  cada CLI de fornecedor.
- **tmux em falta:** instale-o (`brew install tmux` ou `apt install tmux`) e
  deixe o doctor confirmar.
- **Um fornecedor não é detetado:** confirme que a CLI está instalada e que o executável está no seu `PATH`. Depois, volte a executar `reevesagents doctor`.
- **Um fornecedor detetado fica bloqueado após o arranque:** execute `reevesagents peek <agent-id>` para ver se está à espera no ecrã de início de sessão. Nesse caso, inicie sessão pela CLI do fornecedor.
- **A Web UI reporta pacotes em falta:** os módulos opcionais `ws` e
  `@lydell/node-pty` ficaram de fora na instalação. Uma reinstalação normal
  volta a trazê-los.
- **Porta já em uso:** não há nada de errado. O `reevesagents web` limita-se a
  ocupar a porta livre seguinte e a imprimir o URL. Passe `--port <n>` se
  quiser uma em concreto.
- Mais detalhe em [Resolução de Problemas](https://reevesagents.mertkayacs.com/pt/docs/#troubleshooting).

## Para onde ir a seguir

- [Início da documentação](README.md): o índice completo da documentação.
- [Comandos](https://reevesagents.mertkayacs.com/pt/docs/#commands): todos os subcomandos e flags.
- [Agent control](https://reevesagents.mertkayacs.com/pt/docs/#agent-control): o modelo opt-in completo.
- [Configuração](https://reevesagents.mertkayacs.com/pt/docs/#configuration): o que fica em `~/.reeves`.
- [docs/mcp.md](mcp.md): o design do Agent control e a lista de ferramentas.
