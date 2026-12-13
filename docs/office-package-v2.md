# Pacchetti ufficio 2

Lo ZIP conserva manifest.xml e office.json con inventario, dimensioni e SHA-256. Entrambe le versioni nel manifest e il formato JSON devono coincidere. I pacchetti 1 restano importabili. Ogni nuova esportazione usa il formato 2.

Oltre al layout e alle istruzioni personali integrali, profile conserva la modalità richiesta, il contratto MCP, il runtime, la scelta di accesso condiviso per agente, i ruoli di esecuzione per chiave logica e, se presente, la policy testuale e strutturata con revisione, percorsi relativi, limiti, quorum e tipo di pubblicazione. Gli uffici privi di policy sono esplicitamente unmanaged.

## Trasferimento tra istanze

1. Prima di esportare, controllare che le istruzioni e le regole in testo libero non contengano segreti o indicazioni legate a una macchina. Nella descrizione personale mantenere solo ruolo e competenze. Le istruzioni restano testo integrale.
2. In Importa/Esporta verificare nell’anteprima le istruzioni e le regole. Gli avvisi sui riferimenti locali sono indicativi. Lasciare deselezionata la creazione del repository per importare offline senza alcuna operazione su Forgejo. L'opzione di creazione richiede una nuova anteprima e crea esclusivamente un repository privato nuovo.
3. Per usare un repository esistente scegliere manualmente Gestione piani, il nuovo piano e Collega esistente. Conservare il repository autorevole locale. Nessun caricamento di dati dal pacchetto nel repository. Verificare e adattare le istruzioni prima di avviare gli agenti in pausa.
4. Il profilo importato resta una proposta conservata nel registro privato dell'importazione, disponibile anche alla successiva esportazione. Per attivarlo seguire il provisioning locale, assegnando le nuove identità e il target, verificando le protezioni e approvando la policy localmente. La configurazione attiva locale ha precedenza. Non vengono importati autorizzazioni, credenziali, indirizzi di servizi, repository, destinazione fisica, grant o ricevute.

Il cambio di versione non rielabora gli archivi già importati e non cambia i binding esistenti. Il recupero di un'importazione interrotta senza repository non invoca Forgejo. I vecchi journal mantengono le protezioni relative alle risorse già create.

La sezione instance conserva modello e livello di ragionamento Codex predefiniti e testi personalizzati dei prompt comuni. Esclude autori, timestamp, endpoint e materiale di accesso. I testi vengono conservati integralmente. Verificare che non contengano riferimenti riservati prima di condividere lo ZIP. In Importa/Esporta, espandere una voce conclusa per consultare profilo di origine e mappa degli agenti. Questi dati restano una fotografia locale. Le impostazioni globali dell’istanza di destinazione restano invariate.
