# Plugin Codex di Agent Office Palace

Il plugin unisce il MCP richiedenti e la skill `office-request`. Il backend Office rimane responsabile di autorizzazioni, workflow e persistenza. Il plugin non contiene policy degli uffici, un secondo motore, credenziali Forgejo o l'accesso ChatGPT degli agenti.

## Creare il pacchetto

Da un checkout verificato:

```sh
python scripts/pack-codex-plugin.py /destinazione/office-codex.zip \
  --url https://HOST:8444/mcp --instance UUID-ISTANZA --ca /percorso/ca-pubblica.pem
```

Il builder usa una lista chiusa di componenti. Include manifest, MCP, skill, installer, licenza, configurazione pubblica dell'istanza e, se indicata, CA pubblica. Il file `checksums.json` inventaria tutti gli altri file con SHA256. Un output esistente non viene sovrascritto. Token, file privati e configurazioni Codex personali non sono input del builder.

## Installare nei client

Codex deve supportare i comandi `plugin marketplace add` e `plugin add`. La qualifica iniziale usa Codex CLI0.173.0-alpha.4.1 tramite il suo app-server nativo, con profili di prova isolati e zero turni di modello.

Su Windows estrarre lo ZIP, rendere attendibile la CA dell'istanza dopo verifica dell'impronta e avviare `Install.ps1`. Con un file di accesso privato fornito dall'amministratore:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install.ps1 -AccessFile C:\percorso-riservato\accesso.json
```

In assenza del file l'installer chiede il token con input nascosto. Il token viene cifrato mediante DPAPI per l'utente corrente in una directory privata esterna al plugin. Il MCP usa l'helper HTTP nativo di Codex per leggere gli header; nessuna nuova shell o funzione amministrativa viene esposta come strumento all'agente. Il pacchetto rimane privo di segreti. Il file di accesso originale resta sotto il controllo dell'utente.

L'installer registra un marketplace locale specifico dell'UUID e abilita il plugin con i comandi ufficiali. Non modifica AGENTS, AI, Second Brain, altre connessioni o il trust certificati. Riavviare Codex e aprire una nuova chat dopo l'installazione. Per altri sistemi seguire il README incluso, usando la configurazione HTTP e un token nell'ambiente del processo.

## Attivazione server

La distribuzione Office include l'immagine dedicata ma l'aggiornamento non attiva il servizio. L'operatore deve predisporre binding, policy approvata, controller, auditor, fencing, grant e identita degli esecutori come nel [contratto MCP](office-ingress.md). Non abilitare scritture tramite un semplice flag o modificando le protezioni di uffici esistenti.

Il launcher rootless `distribution/request-adapter.py` monta soltanto il socket del backend, espone la porta loopback4620 e conserva lo stato per gli aggiornamenti successivi. Un proxy TLS puo esporre un endpoint dedicato `https://HOST:8444/mcp`, mantenendo Office443 e Forgejo8443. Preservare Authorization, X-AOP-Instance, X-AOP-Contract e Origin, riscrivere Host verso l'indirizzo loopback del gateway, limitare corpo e timeout, non esporre altri percorsi.

Il processo backend deve poter leggere la CA pubblica per Git/HTTPS. I file e le chiavi private del proxy mantengono i propri permessi; copiare il solo certificato pubblico in un percorso leggibile dal backend. Il client verifica TLS e l'UUID atteso: nessun fallback verso altre istanze e nessuna disabilitazione dei controlli dei certificati.

## Gestione degli accessi

L'operatore puo usare `deploy/debian/office-mcp-access.py` dalla console amministrativa, eseguito come utente di servizio. `grant` crea un token di24ore ristretto agli uffici indicati; le scritture richiedono `--write` e un profilo controlled. Il segreto viene scritto solo in un nuovo file privato, mai su stdout. `list` non restituisce hash o token, `revoke` revoca il grant al prossimo controllo del backend. Il tool non e nel plugin e non e disponibile tramite MCP.

Esempio nella VM predisposta:

```sh
runuser -u agentoffice -- python3 /usr/local/sbin/agent-office-mcp-access \
  --config /var/lib/agent-office-palace/office-mcp/private/configuration.json grant \
  --subject nome-client --office collaudo-mcp --write \
  --output /var/lib/agent-office-palace/office-mcp/private/accesso-client.json
```

Gli incarichi visibili restano quelli del richiedente o assegnati esplicitamente; il token non da accesso generale a tutti gli incarichi di un ufficio. Collegare un'issue esistente richiede anche il relativo permesso puntuale sul server.

## Recupero

Conservare insieme dati Office, registro operativo, configurazione e stato privato del gateway, oltre ai dati Forgejo. Il normale riavvio conserva richieste e fencing; il rollback applicativo non ripristina automaticamente dati operativi piu vecchi. Non cancellare binding o archivio operativo per eliminare un errore: prima drenare, preservare lo storico e riconciliare il tracker secondo il contratto. Una copia della VM non deve acquisire automaticamente la proprieta del medesimo repository.
