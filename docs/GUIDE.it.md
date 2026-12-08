# Guida dell'Utente di ReevesAgents

[English](GUIDE.md) · [Deutsch](GUIDE.de.md) · [Français](GUIDE.fr.md) · [Español](GUIDE.es.md) · [Português](GUIDE.pt.md) · **Italiano** · [Türkçe](GUIDE.tr.md) · [Русский](GUIDE.ru.md) · [简体中文](GUIDE.zh-Hans.md) · [العربية](GUIDE.ar.md)

Questa guida ti porta da un'installazione pulita fino al punto in cui è un agente a far girare gli altri per te. Quando invece ti servono tutti i comandi e tutte le opzioni, quelli vivono nella [guida online](https://reevesagents.mertkayacs.com/it/docs/).

## Cos'è ReevesAgents

- Uno spazio di lavoro gratuito e locale dove i tuoi agenti di codifica IA (Claude Code, Codex, Hermes, DeepSeek, Kimi, Gemini CLI, Antigravity CLI, Cline CLI, Crush, Goose, Kilo Code, Letta Code, Mistral Vibe, Grok Build, Kiro CLI, Factory Droid, Qoder CLI, Warp, Junie CLI, GitHub Copilot CLI, Cursor CLI, Rovo Dev CLI e altri) lavorano fianco a fianco sulla tua macchina.
- Un agente può creare e guidare gli altri tramite MCP. Per esempio, una sessione Claude Code può far lavorare agenti Codex e Claude Code su compiti separati.
- Puoi anche usare ReevesAgents come un normale spazio di lavoro: genera gli agenti che vuoi e continua ad aggiungerne altri con `reevesagents add`. Restano fianco a fianco, e nessuno guida nessuno finché non colleghi l'MCP.
- Si appoggia alle CLI che hai già, quindi ogni login resta esattamente dov'è sempre stato. ReevesAgents non custodisce mai una chiave API e non tocca mai il tuo traffico verso i modelli.
- Tutto il suo stato è un po' di JSON sotto `~/.reeves`. Non c'è un database da tenere in piedi, niente Docker da scaricare e niente che rimanga acceso in background.

## Prima di iniziare

- macOS, Linux o Windows 10 1809+ (il Windows nativo funziona tramite il runtime winmux (ConPTY) integrato; va bene anche WSL).
- Node.js 22.12 o più recente.
- tmux 3.0 o più recente (non serve su Windows nativo; winmux è incluso in reevesagents).
- Almeno una CLI di provider installata e loggata: Claude Code, Codex, OpenCode, Hermes, Kimi, DeepSeek, Pi, Qwen, Aider, Gemini CLI, Antigravity CLI, Cline CLI, Crush, Goose, Kilo Code, Letta Code, Mistral Vibe, Grok Build, Kiro CLI, Factory Droid, Qoder CLI, Warp, Junie CLI, GitHub Copilot CLI, Cursor CLI o Rovo Dev CLI.

## Strumenti

- Quattro strumenti affiancano le CLI di coding: Perplexity CLI (ricerca web), Google Colab CLI (runtime CPU, GPU e TPU), Hugging Face CLI (modelli e dataset sull'Hub) e Ollama (modelli locali e cloud). Gli agenti li eseguono dalla propria shell.
- `reevesagents tools` mostra quali sono installati e se hai effettuato l'accesso (per Ollama: se il server risponde), con scopo e comando di esempio per ciascuno. Aggiungi `--json` per gli script.
- Un agente con l'MCP collegato chiama `list_tools` per ottenere la stessa lista.

## Installa e verifica

- Installalo con Homebrew: `brew install mertkayacs/reevesagents/reevesagents`, oppure globalmente con un gestore di pacchetti Node come pnpm: `pnpm add -g reevesagents`
- Controlla la tua macchina: `reevesagents doctor` (verifica Node, tmux, la cartella dello stato e quali CLI di provider riesce a vedere).
- Avvialo: `reevesagents`
- Preferisci npm, Yarn, Bun o npx? Vedi [Installazione](https://reevesagents.mertkayacs.com/it/docs/#install) nella guida online.

## Il tuo primo run

Il modo più rapido e riproducibile di partire è la riga di comando. Un run ha un agente lead e quanti worker vuoi, e ogni agente si scrive come `provider[:nickname[:model]]`:

```sh
reevesagents spawn claude-code:lead codex:worker \
  --name "first run" \
  --prompt "Say hello and list the files in this folder."
```

- `claude-code:lead` è il lead, `codex:worker` è un worker. Senza agenti nominati, il run usa `codex` come default.
- `--name` etichetta il run, `--cwd` imposta la cartella di lavoro (di default quella in cui ti trovi) e `--prompt` viene incollato in ogni agente.

Preferisci partire da un'interfaccia? Lancia `reevesagents` per la TUI, oppure `reevesagents web` per la Web UI locale, e crea il run da lì.

Non hai voglia di pianificare tutto il team in anticipo? Genera un agente e fai crescere lo spazio di lavoro strada facendo. `add` si unisce al tuo run più recente, così non c'è nessun id di run da copiare in giro:

```sh
reevesagents spawn claude-code:lead
reevesagents add codex:worker
```

## I cinque modi di usarlo

Agli stessi run arrivi da cinque superfici. Scegli quella che si adatta al momento:

- **TUI** (`reevesagents`): l'app da terminale dove si finisce per vivere. È tutta a menu, quindi ti bastano le frecce.
- **Web UI** (`reevesagents web`): gli stessi run su una sola pagina del browser, con una vista dal vivo dentro qualsiasi agente. Risponde solo e soltanto su loopback.
- **CLI** (`reevesagents spawn`, `runs`, `peek`, `open`, `stop`): per gli script, o per i giorni in cui preferisci digitare piuttosto che navigare.
- **tmux**: il posto dove gli agenti vivono davvero. Siccome ognuno è una CLI reale nel suo riquadro, chiudere la TUI o la Web UI non interrompe nessuno.
- **Agent control** (`reevesagents attach <cli>`): l'MCP opt-in che mette un agente alla guida degli altri. La sezione dopo lo percorre passo passo.

## Lascia che un agente guidi gli altri

È la funzione centrale, e resta spenta finché non sei tu ad accenderla.

- Accendila per la tua CLI con `reevesagents attach cc`, oppure lancia `reevesagents attach` da solo per collegare ogni CLI installata in grado di ospitarla. La schermata **Controllo agenti** nella TUI e nella Web UI fa la stessa identica cosa.
- `reevesagents hosts` ti dice a che punto sei: tutte le CLI presenti sulla macchina, e quali di loro sono collegate.
- Poi riavvia quella CLI una volta, perché gli strumenti vengono caricati solo all'avvio della sessione (è MCP puro e semplice, il modo standard con cui uno strumento di agente espone comandi a un altro).
- Da lì in poi il tuo agente può mettere un nuovo agente su un compito, scriverci dentro, leggere cosa sta facendo e approvare o negare qualunque cosa chieda.

Un esempio concreto: collega Claude Code, riavvialo, e da dentro una sola sessione Claude Code puoi lanciare un agente Codex su una issue e un secondo agente Claude Code su un'altra, e poi seguirli e pilotarli entrambi.

- CLI che oggi possono ospitarlo: claude, codex, kimi, qwen, opencode, hermes, agy. OpenCode si collega allo stesso modo, con `reevesagents attach opencode` o con un semplice `reevesagents attach`.
- I worker questi strumenti di default non li ricevono, quindi un worker non può generare altri agenti. Se vuoi che uno guidi dei sub-agenti suoi, collega l'MCP anche alla sua CLI.
- Per scollegarti più avanti: `reevesagents detach cc`.

## Attività quotidiane

- Vedi cosa sta girando: `reevesagents runs` (aggiungi `--json` per gli script).
- Tieni d'occhio un agente senza lasciare la shell: `reevesagents peek <agent> -n 40`.
- Aspetta che un agente finisca invece di controllarne di continuo lo stato: `reevesagents wait <agent> --timeout 300`
  attende che il riquadro sia inattivo e poi mostra le ultime righe una sola volta.
  Codici di uscita: 0 inattivo, 1 tempo scaduto, 2 il provider non ha un segnale affidabile
  di attività, 3 l’agente o il suo riquadro non è più disponibile.
- Salta nel riquadro tmux di un agente: `reevesagents open <agent>`.
- Ferma un intero run: `reevesagents stop <run> --yes`.
- Ferma un singolo agente: `reevesagents kill <agent> --yes`.
- Vedi cosa stanno chiedendo gli agenti: `reevesagents approvals`, poi `approve <id>` o `deny <id>`.
- `stop` e `kill` terminano il lavoro, e i comandi `delete` rimuovono i record terminati. Tutti si rifiutano di girare senza `--yes`.

## Tenere i costi bassi

- Metti davanti un modello economico o gratuito a fare da smistatore, e lascia che svegli quello costoso solo quando un compito se lo merita davvero.
- Codice di routine e test sono esattamente il mestiere dei modelli più economici. Tieni quello grande per pianificare e progettare, invece di pagarlo per scrivere boilerplate.
- Qualunque cifra ti costi, è la normale fatturazione dei tuoi provider. ReevesAgents di suo non ci aggiunge niente.

## Quando qualcosa non torna

- Parti da `reevesagents doctor`, perché il più delle volte il problema te lo dice per nome: passa in rassegna Node, tmux, la cartella dello stato e ogni CLI di provider.
- **tmux manca:** installalo (`brew install tmux` o `apt install tmux`) e lascia che sia doctor a confermare.
- **Un provider non viene rilevato:** verifica che la sua CLI sia installata e che il suo eseguibile sia nel tuo `PATH`. Poi esegui di nuovo `reevesagents doctor`.
- **Un provider rilevato si blocca all'avvio:** esegui `reevesagents peek <agent-id>` per vedere se è fermo alla schermata di accesso. In tal caso, accedi tramite la CLI del provider.
- **La Web UI segnala pacchetti mancanti:** i moduli opzionali `ws` e `@lydell/node-pty` sono stati saltati all'installazione. Di solito basta reinstallare per riaverli.
- **Porta già in uso:** non si è rotto niente; `reevesagents web` prende la prima porta libera e stampa l'URL. Passa `--port <n>` se vuoi decidere tu quale.
- Più dettagli in [Risoluzione dei problemi](https://reevesagents.mertkayacs.com/it/docs/#troubleshooting).

## Dove andare dopo

- [Home della documentazione](README.md): l'indice completo della documentazione.
- [Comandi](https://reevesagents.mertkayacs.com/it/docs/#commands): ogni sottocomando e flag.
- [Agent control](https://reevesagents.mertkayacs.com/it/docs/#agent-control): il modello opt-in completo.
- [Configurazione](https://reevesagents.mertkayacs.com/it/docs/#configuration): cosa vive sotto `~/.reeves`.
- [docs/mcp.md](mcp.md): il design di Agent control e l'elenco degli strumenti.
