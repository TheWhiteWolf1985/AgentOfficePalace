# Importazione di un ufficio

In **Impostazioni -> Gestione piani**, selezionare un ZIP ufficio, usare **Anteprima importazione**, controllare nome del piano e nomi degli agenti, poi **Importa ufficio in pausa**. Modificando un nome occorre aggiornare l'anteprima prima di confermare. Non serve un piano preesistente per importarne uno.

## Comportamento

- Formato e limiti del [pacchetto1](office-package-v1.md) verificati prima di qualunque provisioning. ZIP o manifest non validi non avviano un'operazione.
- Nuova identita di piano, nuovi ID degli agenti, nuovo workspace esclusivo e nuovo repository privato sul Forgejo locale. Nessun collegamento al repository di origine. I percorsi di origine non sono presenti nel pacchetto.
- Soli agenti permanenti Codex Docker, con nome, ruolo, scrivania, aspetto, colori, modello, ragionamento e istruzioni personali. I nomi gia occupati nell'edificio ricevono una proposta con suffisso del piano, modificabile. L'unicita viene controllata di nuovo alla conferma e alla registrazione SQL.
- Valori espliciti e default noti dell'origine conservati. I campi senza valore noto ereditano il default Codex dell'istanza destinataria, se configurato, altrimenti il default della CLI. L'anteprima distingue le provenienze; non avvia Codex per interrogare l'account. Un modello esplicito non viene sostituito silenziosamente.
- Ogni permanente riceve nuove credenziali Forgejo individuali e i permessi del proprio ruolo limitati al nuovo repository. Protezioni e team seguono la stessa implementazione della normale creazione degli agenti.
- Tutti gli agenti sono **in pausa**, configurati per l'accesso Codex condiviso della destinazione. L'importazione non effettua login, non avvia processi Codex e non crea container in esecuzione. Il runtime li prepara dal template locale al primo avvio esplicito dell'utente.
- Documenti, storia Git dell'origine, container, account, chiavi, token, sessioni e task non sono trasferiti. Il nuovo repository ha solo il contenuto iniziale generato localmente da Forgejo.

## Conferma, interruzioni e recupero

L'anteprima non scrive risorse. La conferma usa il digest del pacchetto e dell'anteprima: una configurazione cambiata richiede una nuova verifica. Il client assegna un UUID all'operazione; ripetere la stessa richiesta dopo una risposta persa restituisce la stessa operazione. Riutilizzarlo con un altro pacchetto o altre opzioni viene rifiutato.

Prima degli effetti esterni viene salvato un registro privato in `<dataDir>/office-imports/<UUID>.json`, con risorse previste e avanzamento. E un registro di orchestrazione/recupero, non una seconda fonte della configurazione: dopo la conclusione, le sette tabelle SQLite restano autorevoli. Non contiene credenziali; puo contenere le istruzioni personali incluse nel pacchetto. Il registro e limitato a200 operazioni e non sovrascrive lo storico quando si raggiunge il limite.

Il workspace nuovo ha una cartella contenitore dedicata e un marcatore di proprieta. Il piano non viene aperto finche tutte le identita e la configurazione non sono registrate e l'operazione non e conclusa. Durante il provisioning le modifiche della normale gestione Forgejo sono serializzate.

- **Upload interrotto prima dell'accettazione:** nessuna operazione o risorsa creata.
- **Finestra chiusa dopo l'accettazione:** il lavoro prosegue sul server; l'avanzamento e consultabile riaprendo Gestione piani.
- **Annulla importazione:** richiesta di annullamento controllato. Il trasferimento Git puo essere interrotto; una chiamata Forgejo gia partita termina prima della compensazione.
- **Processo del backend interrotto:** al riavvio le operazioni non concluse vengono compensate prima di aprire i piani. Gli uffici incompleti non vengono esposti all'uso.
- **Errore durante l'importazione:** annullamento delle sole risorse create dall'operazione. Account nuovi, team dedicati, repository, registrazioni SQL, binding, workspace e copie di configurazione della prova vengono rimossi quando la proprieta e verificabile.
- **Servizio irraggiungibile o risorsa inattesa:** stato **Recupero da completare**, elenco delle risorse da verificare e pulsante **Riprova recupero importazione**. Non viene promesso un rollback totale quando Forgejo non risponde. Il recupero riprova la pulizia; non riprende la creazione a meta.

Prima delle rimozioni vengono controllati proprieta/identita del repository e degli account, branch e commit, assenza di contenuti aggiunti, impronta del checkout, marcatori e configurazione del piano. Modifiche o associazioni esterne rilevate vengono conservate. Un clone parziale che contiene gia file di lavoro non verificabili viene conservato per controllo, invece di cancellarlo alla cieca. Dopo un annullamento completo si puo avviare una nuova importazione con un nuovo UUID.

## API amministrative

Tutte le operazioni richiedono sessione amministrativa e stessa origine, usano POST con `application/json`, risposta `Cache-Control: no-store` e messaggi senza segreti.

| Percorso sotto `/api/office-packages` | Corpo e risultato |
|---|---|
| `/preview` | `{id,packageBase64,options?}` -> anteprima con digest di conferma;nessuna scrittura |
| `/import` | `{id,packageBase64,options,confirmation}` ->202 e stato dell'operazione |
| `/operations` | `{}` -> operazioni;`{id}` -> stato puntuale |
| `/cancel` | `{id}` -> annullamento richiesto |
| `/recover` | `{id}` ->202 e nuovo tentativo di pulizia |

`options` contiene `officeName` e `agentNames`, mappa delle chiavi logiche del pacchetto ai nomi desiderati. Il ZIP viene ritrasmesso alla conferma e rivalidato. JSON di preview/import limitato a8MiB, ZIP decodificato a4MiB; richieste di stato limitate a64KiB. La codifica Base64 deve essere canonica. Non sono presenti parametri HTTP per simulare guasti o eseguire codice di collaudo.
