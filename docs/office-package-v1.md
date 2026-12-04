# Pacchetto ufficio, formato 1

Il formato trasferisce la definizione di un ufficio e dei suoi agenti permanenti. **Esportazione, verifica, anteprima e importazione** sono accessibili agli amministratori in Impostazioni -> Importa/Esporta. La sola verifica del pacchetto non crea risorse. L'importazione richiede un'anteprima e una conferma esplicita, come descritto in [Importazione e recupero](office-import.md).

## Interfaccia

La pagina ha due sezioni separate. **Importazione ufficio** contiene la scelta del ZIP, la verifica e l'anteprima da confermare. **Esportazione ufficio** ha un selettore autonomo degli uffici salvati e il pulsante **Esporta**. Il selettore non dipende dal piano corrente o dalla selezione in Gestione piani. Senza uffici disponibili il pulsante rimane visibile ma disabilitato; l'importazione resta disponibile.

La scelta di un ufficio da esportare non modifica le impostazioni del piano. Le bozze d'importazione rimangono intatte quando si aggiorna l'elenco degli uffici o si esporta. Dopo un'importazione completata il nuovo ufficio compare nell'elenco per l'esportazione.

## Archivio e inventario

Estensione `.zip`, massimo 4 MiB. Esattamente due file nella radice:

```text
manifest.xml
office.json
```

ZIP32 con voci normali, nomi UTF-8/ASCII, metodo stored(0) o deflate(8). Non sono supportati ZIP64, cifratura, data descriptor, commenti, campi extra, directory, link, archivi con prefissi/code o file aggiuntivi. Ogni nome deve comparire una sola volta e corrispondere sia all'header locale sia alla directory centrale. I dati non vengono mai estratti sul filesystem.

`manifest.xml` e obbligatorio per contratto, massimo16KiB. Il suo inventario dichiara `office.json`, massimo2MiB, dimensione in byte e SHA256 dei byte UTF-8 esatti, prima della compressione. Controlli ZIP/CRC, inventario, dimensione e hash precedono la lettura della configurazione. Il manifest non contiene l'hash di se stesso o del ZIP. Gli hash interni verificano integrita e corrispondenza dei contenuti.

## Manifest XML

Esempio strutturale; l'impronta e la dimensione sono sostituite con quelle effettive all'esportazione:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<office-package format-version="1" application="agent-office-palace">
  <source version="0.1.341" release="" commit="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"/>
  <exported-at>2026-12-01T10:00:00.000Z</exported-at>
  <requirements reader-format="1" layout="office-v1" runtime="codex"/>
  <files>
    <file path="office.json" bytes="1234" sha256="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"/>
  </files>
</office-package>
```

Gli attributi sono obbligatori, univoci e possono cambiare ordine. I nomi sono sensibili alle maiuscole. Lo spazio fra gli elementi e libero; il documento contiene solo gli elementi nell'ordine indicato. Sono ammessi un prologo XML1.0 UTF-8 e l'eventuale BOM UTF-8. DTD, entita, namespace, commenti, CDATA e altre istruzioni di elaborazione non fanno parte del formato1. Gli attributi sono metadati ASCII, senza riferimenti a entita. Versione e release devono corrispondere; release/commit possono essere stringhe vuote quando non disponibili. Commit valorizzato:40caratteri esadecimali minuscoli. Data:UTC ISO8601 con millisecondi.

La versione software identifica l'origine. La compatibilita e determinata da `format-version`, `reader-format`, `layout`, `runtime` e dallo schema dei dati: non richiede la stessa versione software sulla destinazione. Valori o requisiti sconosciuti vengono rifiutati. Lo schema interno SQLite non e il formato di scambio e non viene trasferito.

## office.json

Testo UTF-8, oggetto con esattamente `formatVersion`, `office`, `agents`:

- `formatVersion`:numero1.
- `office`:esattamente `name`, `palette`, `wing`, `labels`. Nome non vuoto, massimo80caratteri; palette intera0..65535; wing deve essere una delle espansioni del layout supportato. `labels` associa le scrivanie conosciute a `{text,color}`, con limiti e palette dei cartellini dell'applicazione. Autori/date/ID locali sono esclusi.
- `agents`:elenco ordinato dei soli agenti permanenti di tipo agent. Campi ammessi di ogni voce: `key`, `name`, `role`, `deskId`, `color`, `appearance`, `engine`, `initialInstructions`. Nessuna proprieta aggiuntiva e consentita a questi oggetti.

`key` e una chiave logica `agent-1`..`agent-999`, non l'ID del worker originale. Nomi normalizzati e scrivanie sono univoci nel pacchetto. `role`:chief/supervisor/operator; al massimo un chief, assegnato alla chief-desk. Gli altri agenti occupano postazioni ordinarie costruite nell'espansione dichiarata. Nome massimo100caratteri. `color`:HEX o null. `appearance`:modello,acconciatura e canali colore del contratto avatar corrente,oppure null. Istruzioni personali:massimo20000caratteri oppure null. Le istruzioni sono contenuto scritto dall'utente e vengono conservate come richiesto.

`engine` contiene esattamente `provider:"codex"`, `model`, `effort`. Questi ultimi sono `{value,source}`:

| source | value | Significato |
|---|---|---|
| explicit | stringa valida | Configurazione esplicita salvata nell'origine |
| office-default | stringa valida | Default dell'Office noto e risolto sull'origine |
| destination-default | null | Default interno CLI non noto:ereditare dalla destinazione |

I default vengono risolti solo per lo stesso provider. Non si deducono dai consumi o dal modello della sessione corrente. I campi a null rimangono espliciti e sono evidenziati nel rapporto di verifica. La verifica del formato non accede all'account Codex e non certifica la disponibilita effettiva di un modello per quell'account.

Il formato1 richiede agenti Codex Docker. Un permanente di un runtime non supportato interrompe l'esportazione con un messaggio,senza eliminarlo silenziosamente dal pacchetto. Temporanei e shell non rientrano nella selezione. Non sono inclusi percorsi workspace,repo/IDForgejo,account,password,token,hook,sessioni,task,chat,documenti,storiaGit,immagini/decorazioni o impostazioni globali dell'istanza. Le risorse grafiche sono fornite dalla versione dell'applicativo sulla destinazione. Le istruzioni personali e i cartellini fanno parte della configurazione esportata.

## API e comportamento in errore

- `POST /api/office-packages/export?floor=ID`:sessione amministrativa e stessa origine;risposta application/zip con download. Snapshot SQL breve in connessione read-only/query-only,senza migrazioni o avvio di manager. Nessuna lettura degli archivi privati.
- `POST /api/office-packages/validate`:sessione amministrativa,stessa origine,Content-Type application/zip,corpo binario. Restituisce rapporto con `validationOnly:true`,origine,nome ufficio,numero permanenti/cartellini ed eventuali default da ereditare.

La validazione rifiuta il pacchetto prima di qualsiasi provisioning. Il rapporto non e un'autorizzazione o un comando di importazione futura. Upload/download interrotti non lasciano file parziali sul server:il lotto usa buffer limitati in memoria e non salva pacchetti. Un successivo tentativo riparte da una nuova richiesta. Sono vietati side effect su database,container o servizi come conseguenza di una semplice verifica.

L'importazione usa nuovi ID e un nuovo repository privato, propone la rinomina dei conflitti e crea solo permanenti in pausa. Non riutilizza le identita o i percorsi dell'origine. L'orchestrazione e il recupero sono descritti nel contratto operativo collegato sopra; il formato portabile rimane1 e SQLite rimane schema7.
