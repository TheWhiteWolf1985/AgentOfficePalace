# Agent Office Palace per Codex

## Dichiarazioni dalla chat nella versione 0.1.5

Con un ufficio documentale compatibile, puoi chiedere di registrare anche un singolo dettaglio scritto in chat. La skill conserva la dichiarazione autorizzata nei criteri dell'incarico. Office cita il testo nella nuova nota e lo attribuisce al richiedente. Non occorre allegare la conversazione. Le verifiche tecniche indipendenti richiedono evidenze proprie.

Il server accetta criteri fino a 500 caratteri e citazioni fino a 400 caratteri ciascuna. La nota può avere fino a dieci citazioni e rimandi da pagine esistenti. Escludere dati riservati e messaggi estranei. Per gli incarichi in corso verificare che Office riconosca i criteri originali prima di riprendere la revisione.

L'aggiornamento della VM non aggiorna i plugin sui PC. Installare il pacchetto generico 0.1.5 sul client mantenendo endpoint, identità dell'istanza e autorizzazioni locali.

## Installazione

Plugin unico: MCP remoto e skill `office-request`. Non contiene un server locale, policy degli uffici, token o account. Il server e le operazioni restano nella VM Office. Usare un grant dedicato per client, con soli uffici e azioni necessari.

## Windows

Estrarre il pacchetto in una cartella, quindi eseguire `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install.ps1` da PowerShell. La policy di esecuzione del sistema non viene modificata. Il pacchetto specifico dell’istanza contiene gia URL e identificativo. Il programma chiede il token senza mostrarlo, lo protegge con DPAPI per l’utente Windows corrente e registra il plugin mediante i comandi ufficiali Codex. Non modifica AGENTS, AI, Second Brain o altre connessioni. Riavviare Codex e aprire una nuova chat.

Il certificato HTTPS deve essere attendibile prima del collegamento. Se fornita, `office-ca.pem` e la CA PUBBLICA dell’istanza: verificarne l’impronta con l’amministratore. L’installer non cambia il trust del PC.

La credenziale rimane fuori dalla cartella del plugin, sotto `private/requester.json` nella destinazione locale, cifrata per lo stesso utente e con ACL privata. Non copiarla su altri PC. Il server puo emettere accessi temporanei (24 ore per impostazione predefinita) oppure un accesso macchina senza scadenza automatica mediante `grant --no-expiry`. Il file di accesso dichiara sempre `expires`: una data per gli accessi temporanei, `null` esplicito per quelli persistenti. Il plugin 0.1.4 supporta entrambi; un campo assente o non valido viene rifiutato. Per un token inserito manualmente usare `-NoExpiry` solo se il server lo ha emesso senza scadenza. Nessuna opzione client prolunga la validita del token sul server. Tutti gli accessi restano revocabili e limitati a istanza, ufficio e azioni. L’helper legge il token e stampa soltanto gli header per il trasporto Codex; non e uno strumento disponibile all’agente.

## Altri sistemi e configurazione esplicita

Il plugin usa il formato Codex `.codex-plugin/plugin.json` con `.mcp.json` e `skills/`. Per installazione manuale, copiare il plugin in un marketplace locale, impostare nella `.mcp.json` l’URL HTTPS dell’istanza, `X-AOP-Instance` e `X-AOP-Contract=1`; fornire `AOP_REQUEST_TOKEN` nell’ambiente del processo Codex. Non inserire il token nel manifest o nel pacchetto. Nessuna espansione implicita di variabili e usata nell’URL.

La configurazione iniziale punta intenzionalmente a `office.invalid` e a un UUID nullo: non e utilizzabile finche l’amministratore non la configura. Non disabilitare la verifica TLS. Non usare l’accesso condiviso ChatGPT dell’Office per autenticare il richiedente MCP.

## Prova

Chiedere a Codex: «Usa Agent Office Palace, verifica l’istanza, elenca gli uffici autorizzati e leggimi le regole dell’ufficio scelto». Se il profilo consente scritture, presentare un incarico con criteri di successo e conservare la ricevuta. La conferma tecnica non equivale alla presa in carico del Capo o alla consegna.

Gli otto strumenti previsti sono `office_identity`, `office_offices`, `office_policy`, `office_status`, `office_delivery`, `office_submit`, `office_link`, `office_clarify`. Quelli mutabili compaiono solo quando il server ne consente l’uso. Non sono disponibili shell, amministrazione o delega diretta ai singoli agenti.

## Accessi dedicati

L'amministratore della VM puo generare un grant per ciascun client con `runuser -u agentoffice -- python3 /usr/local/sbin/agent-office-mcp-access --config /percorso/configuration.json grant --subject nome-client --office ID --write --output /var/lib/agent-office-palace/office-mcp/private/accesso-client.json`. Il file di accesso e privato, separato dal plugin e valido24ore; consegnarlo mediante un canale riservato. Su Windows si puo passare `-AccessFile C:\percorso-riservato\accesso-client.json` a Install.ps1. Il file originale rimane sotto il controllo dell'utente; il plugin usa solo la copia cifrata DPAPI.

`list` elenca gli accessi senza token; `revoke --id ID` revoca un singolo grant. La revoca e verificata dal backend prima delle nuove operazioni. Nessun comando di provisioning e incluso negli strumenti MCP o nella skill.

Per la CA privata su Windows, dopo averne verificato l'impronta, l'utente puo importare il solo certificato pubblico con `Import-Certificate -FilePath .\office-ca.pem -CertStoreLocation Cert:\CurrentUser\Root`. Questa e una scelta esplicita sul client, non un'operazione dell'installer. Riavviare Codex dopo il cambiamento.
