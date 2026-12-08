# ReevesAgents-Benutzerhandbuch

[English](GUIDE.md) · **Deutsch** · [Français](GUIDE.fr.md) · [Español](GUIDE.es.md) · [Português](GUIDE.pt.md) · [Italiano](GUIDE.it.md) · [Türkçe](GUIDE.tr.md) · [Русский](GUIDE.ru.md) · [简体中文](GUIDE.zh-Hans.md) · [العربية](GUIDE.ar.md)

Dieses Handbuch bringt dich von der frischen Installation bis zu dem Punkt, an dem ein
Agent die anderen für dich betreibt. Und wenn du stattdessen jeden Befehl mit jeder
Option brauchst: Das steht im [Online-Handbuch](https://reevesagents.mertkayacs.com/de/docs/).

## Was ReevesAgents ist

- Ein kostenloser, lokaler Arbeitsbereich, in dem deine KI-Coding-Agenten
  (Claude Code, Codex, Hermes, DeepSeek, Kimi, Gemini CLI, Antigravity CLI, Cline CLI, Crush,
  Goose, Kilo Code, Letta Code, Mistral Vibe, Grok Build, Kiro CLI,
  Factory Droid, Qoder CLI, Warp, Junie CLI, GitHub Copilot CLI, Cursor CLI,
  Rovo Dev CLI und weitere) Seite an Seite auf deiner Maschine arbeiten.
- Ein Agent kann die anderen per MCP erstellen und steuern. Eine
  Claude-Code-Sitzung kann zum Beispiel Codex- und Claude-Code-Agenten an
  getrennten Aufgaben betreiben.
- Du kannst ReevesAgents auch als normalen Arbeitsbereich nutzen: Spawne die
  gewünschten Agenten und füge mit `reevesagents add` immer weitere hinzu. Sie
  laufen nebeneinander, und niemand steuert irgendwen, bis du dich für den MCP
  entscheidest.
- Es setzt auf den CLIs auf, die du ohnehin hast, jedes Login bleibt also da, wo es
  immer war. ReevesAgents hält nie einen API-Schlüssel und rührt deinen Modell-Traffic
  nicht an.
- Der gesamte State ist ein bisschen JSON unter `~/.reeves`. Es gibt keine Datenbank,
  die du betreiben müsstest, kein Docker-Image, das gezogen werden will, und nichts,
  was im Hintergrund mitläuft.

## Bevor du anfängst

- macOS, Linux oder Windows 10 1809+ (natives Windows läuft über die eingebaute winmux (ConPTY)-Laufzeit; WSL geht auch).
- Node.js 22.12 oder neuer.
- tmux 3.0 oder neuer (auf nativem Windows nicht nötig; winmux kommt mit reevesagents).
- Mindestens eine Provider-CLI installiert und angemeldet: Claude Code, Codex,
  OpenCode, Hermes, Kimi, DeepSeek, Pi, Qwen, Aider, Gemini CLI, Antigravity CLI, Cline CLI,
  Crush, Goose, Kilo Code, Letta Code, Mistral Vibe, Grok Build, Kiro CLI,
  Factory Droid, Qoder CLI, Warp, Junie CLI, GitHub Copilot CLI, Cursor CLI oder
  Rovo Dev CLI.

## Tools

- Neben den Coding-CLIs gibt es vier Tools: Perplexity CLI (Websuche),
  Google Colab CLI (CPU-, GPU- und TPU-Runtimes), Hugging Face CLI (Modelle und
  Datensätze auf dem Hub) und Ollama (lokale und Cloud-Modelle). Die Agenten
  starten sie aus ihrer eigenen Shell.
- `reevesagents tools` zeigt, welche davon installiert sind und ob du angemeldet
  bist (bei Ollama: ob der Server antwortet), jeweils mit Zweck und
  Beispielbefehl. Für Skripte gibt es `--json`.
- Ein Agent mit angehängtem MCP holt sich dieselbe Liste über `list_tools`.

## Installation und Überprüfung

- Installiere es mit Homebrew: `brew install mertkayacs/reevesagents/reevesagents`,
  oder global mit einem Node-Paketmanager wie pnpm: `pnpm add -g reevesagents`
- Prüfe deine Maschine: `reevesagents doctor` (prüft Node, tmux, den State-Ordner
  und welche Provider-CLIs sichtbar sind).
- Starte es: `reevesagents`
- Lieber npm, Yarn, Bun oder npx? Siehe [Installation](https://reevesagents.mertkayacs.com/de/docs/#install)
  im Online-Handbuch.

## Dein erster Durchlauf

Am schnellsten reproduzierbar startest du von der Kommandozeile. Ein Durchlauf hat einen
Lead-Agenten und beliebig viele Worker; jeder Agent wird als `provider[:nickname[:model]]`
geschrieben:

```sh
reevesagents spawn claude-code:lead codex:worker \
  --name "first run" \
  --prompt "Say hello and list the files in this folder."
```

- `claude-code:lead` ist der Lead, `codex:worker` ein Worker. Ohne benannten Agenten
  fällt der Durchlauf auf `codex` zurück.
- `--name` benennt den Durchlauf, `--cwd` setzt den Arbeitsordner (Standard: dort, wo du
  gerade bist), und `--prompt` wird in jeden Agenten eingefügt.

Lieber visuell starten? Führe `reevesagents` für die TUI oder `reevesagents web` für
die lokale Web UI aus und lege den Durchlauf dort an.

Du willst nicht das ganze Team im Voraus planen? Spawne einen Agenten und lass den
Arbeitsbereich mit der Zeit wachsen. `add` hängt sich an deinen jüngsten Durchlauf,
es gibt also keine Durchlauf-id zum Herumkopieren:

```sh
reevesagents spawn claude-code:lead
reevesagents add codex:worker
```

## Die fünf Wege, es zu nutzen

Du erreichst dieselben Durchläufe über fünf Oberflächen. Nimm die, die gerade passt:

- **TUI** (`reevesagents`): die Terminal-App, in der die meisten am Ende wohnen. Alles
  ist ein Menü, du kommst also mit den Pfeiltasten überall hin.
- **Web UI** (`reevesagents web`): dieselben Durchläufe auf einer Browserseite, mit
  Live-Blick in jeden Agenten. Sie antwortet grundsätzlich nur auf Loopback.
- **CLI** (`reevesagents spawn`, `runs`, `peek`, `open`, `stop`): für Skripte, oder für
  die Tage, an denen du lieber tippst als klickst.
- **tmux**: Hier leben die Agenten wirklich. Weil jeder eine echte CLI im eigenen Pane
  ist, unterbricht das Schließen der TUI oder Web UI niemanden.
- **Agent-Control** (`reevesagents attach <cli>`): der Opt-in-MCP, über den ein Agent die
  anderen steuert. Der nächste Abschnitt geht ihn Schritt für Schritt durch.

## Lass einen Agenten die anderen steuern

Das ist die Kernfunktion, und sie bleibt aus, bis du sie einschaltest.

- Schalte sie für deine CLI mit `reevesagents attach cc` ein, oder verbinde mit einem
  bloßen `reevesagents attach` gleich jede installierte CLI, die den Server hosten kann.
  Der Bildschirm **Agentensteuerung** in der TUI und Web UI tut dasselbe.
- `reevesagents hosts` zeigt dir, wo du stehst: jede CLI auf der Maschine, und welche
  davon verbunden sind.
- Starte diese CLI danach einmal neu, denn Tools werden nur beim Sitzungsstart eingelesen
  (das ist schlichtes MCP, der Standardweg, über den ein Agent-Tool einem anderen Befehle
  bereitstellt).
- Von da an kann dein Agent einen neuen Agenten auf eine Aufgabe setzen, in ihn
  hineintippen, mitlesen, was er gerade tut, und freigeben oder ablehnen, was auch immer
  er anfragt.

Ein Beispiel aus der Praxis: Hänge ReevesAgents an Claude Code an, starte es neu, und aus
einer einzigen Claude-Code-Sitzung heraus setzt du einen Codex-Agenten auf ein Issue und
einen zweiten Claude-Code-Agenten auf ein anderes. Danach schaust du beiden zu und lenkst
sie.

- CLIs, die das heute hosten können: claude, codex, kimi, qwen, opencode, hermes, agy.
  OpenCode hängst du genauso an, mit `reevesagents attach opencode` oder einem bloßen `reevesagents attach`.
- Worker bekommen diese Tools standardmäßig nicht, ein Worker kann also keine weiteren
  Agenten starten. Soll ein Worker eigene Sub-Agenten steuern, hänge den MCP auch an
  seine CLI an.
- Zum späteren Trennen: `reevesagents detach cc`.

## Alltägliche Aufgaben

- Sieh nach, was läuft: `reevesagents runs` (mit `--json` für Skripte).
- Beobachte einen Agenten, ohne deine Shell zu verlassen: `reevesagents peek <agent> -n 40`.
- Warte, bis ein Agent fertig ist, statt seinen Status laufend abzufragen: `reevesagents wait <agent> --timeout 300`
  wartet, bis der Pane inaktiv ist, und gibt dann die letzten Zeilen einmal aus. Exit-Codes:
  0 inaktiv, 1 Zeitlimit erreicht, 2 der Anbieter meldet keinen verlässlich erkennbaren Beschäftigtstatus,
  3 der Agent oder sein Pane ist nicht mehr da.
- Spring in den tmux-Pane eines Agenten: `reevesagents open <agent>`.
- Stoppe einen ganzen Durchlauf: `reevesagents stop <run> --yes`.
- Stoppe einen einzelnen Agenten: `reevesagents kill <agent> --yes`.
- Sieh nach, worum Agenten gerade bitten: `reevesagents approvals`, dann
  `approve <id>` oder `deny <id>`.
- `stop` und `kill` beenden Arbeit, und die `delete`-Befehle räumen beendete Datensätze
  weg. Ohne `--yes` läuft keiner von ihnen.

## Kosten niedrig halten

- Setz ein günstiges oder kostenloses Modell als Router davor und lass es das teure nur
  dann wecken, wenn eine Aufgabe das wirklich verdient.
- Routine-Code und Tests sind genau das, wofür die günstigeren Modelle da sind. Heb dir
  das große fürs Planen und Entwerfen auf, statt es fürs Boilerplate-Tippen zu bezahlen.
- Und was immer dich das kostet: Es ist die ganz normale Abrechnung deiner Provider.
  ReevesAgents selbst legt nichts obendrauf.

## Wenn etwas hakt

- Fang mit `reevesagents doctor` an, denn meist nennt es dir das Problem direkt: Node,
  tmux, der State-Ordner und jede Provider-CLI werden geprüft.
- **tmux fehlt:** Installiere es (`brew install tmux` oder `apt install tmux`) und lass
  es dir von doctor bestätigen.
- **Ein Provider wird nicht erkannt:** Prüfe, ob seine CLI installiert ist und ob die ausführbare Datei in deinem `PATH` liegt. Führe dann `reevesagents doctor` erneut aus.
- **Ein erkannter Provider kommt nach dem Start nicht weiter:** Prüfe mit `reevesagents peek <agent-id>`, ob der Provider auf dem Anmeldebildschirm wartet. Melde dich gegebenenfalls über die CLI des Providers an.
- **Die Web UI meldet fehlende Pakete:** Die optionalen Module `ws` und
  `@lydell/node-pty` wurden bei der Installation übersprungen. Eine gewöhnliche
  Neuinstallation bringt sie zurück.
- **Port bereits in Benutzung:** Da ist nichts kaputt. `reevesagents web` nimmt einfach
  den nächsten freien Port und gibt die URL aus. Übergib `--port <n>`, wenn dir der
  Port nicht egal ist.
- Mehr Details unter [Fehlerbehebung](https://reevesagents.mertkayacs.com/de/docs/#troubleshooting).

## Wie es weitergeht

- [Doku-Übersicht](README.md): der vollständige Dokumentationsindex.
- [Befehle](https://reevesagents.mertkayacs.com/de/docs/#commands): jeder Subcommand mit allen Flags.
- [Agent-Control](https://reevesagents.mertkayacs.com/de/docs/#agent-control): das vollständige Opt-in-Modell.
- [Konfiguration](https://reevesagents.mertkayacs.com/de/docs/#configuration): was unter `~/.reeves` liegt.
- [docs/mcp.md](mcp.md): das Agent-Control-Design und die Tool-Liste.
