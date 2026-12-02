# Ambienti Industrial

L'integrazione usa le consegne approvate del 1 dicembre 2026: ufficio e atrio `2026-12-01-industrial-v02`, sala server `2026-12-01-industrial-v01` e sala riunioni condivisa approvata il 2 dicembre. Ogni ambiente viene importato e verificato separatamente. I Blender e i pacchetti originali sono ingressi in sola lettura; i file utilizzati dall'app sono in `src/client/models/` e i relativi contratti in `src/shared/*-data.ts`.

## Ufficio

Il modello base, le due ali e le sedute aggiuntive sostituiscono le rispettive geometrie precedenti. Una sola ala e visibile per volta. Ogni piano conserva il pavimento e il soffitto chiusi della configurazione base. Le tre varianti di collegamento della consegna contengono ancora scaletta, palo dei pompieri e le relative aperture: sono escluse dall'importazione e dal caricatore. L'ascensore resta il collegamento fra i piani. Le 16 scrivanie principali, le 4 di espansione, le 12 sedute aggiuntive, le 5 postazioni della saletta e la scrivania riservata al capo mantengono gli ID applicativi.

Capo ufficio e saletta riunioni sono a quota pavimento, alle estremita opposte della parete dei Documenti. I percorsi, le sedute, le superfici della riunione e la configurazione dei quadri usano le posizioni attuali. Le scale e il soppalco precedenti non partecipano alla costruzione o alla navigazione. La porta del capo ruota sul proprio pivot; le due ante della saletta scorrono. I collider seguono le ante durante apertura e chiusura. I collider delle ali sono derivati dalle geometrie correnti; il tappo e la pianta della sola ala chiusa vengono disattivati all'espansione.

Le otto superfici indipendenti mantengono il significato: Issues, Pull Request, coda, servizi, TV, output riunione, targa riunione e lavagna condivisa. La superficie del monitor fisso del capo riceve lo stesso terminale usato dal portatile. Dimensioni del monitor e trasformazioni dei nodi derivano dal modello; i contenuti applicativi restano separati dai materiali circostanti.

## Atrio

Reception, logo condiviso, due receptionist e dieci posti di attesa restano collegati agli stessi elementi applicativi. Le matrici dei posti e dei punti di alzata vengono lette dal GLB corrente. La scala e la sua scritta sono gia assenti dalla consegna: l'importatore non applica piu tagli o ricostruzioni riferiti al vecchio modello. Il soffitto fisico comprende la chiusura del vano precedente.

## Sala server

Restano 60 rack, due postazioni operative, sei estrattori e le otto superfici predisposte. I tre pannelli mantengono i contenuti e le autorizzazioni esistenti: stato VM, console VM e servizi Docker. La porta conserva l'apertura automatica gia presente, con collider aggiornato dalla geometria durante la rotazione; i rotori hanno un'animazione visiva. Tastierino e monitor delle postazioni conservano il comportamento precedente: questa sostituzione grafica non aggiunge una nuova autenticazione PIN o nuove associazioni ad agenti.

Il pavimento mantiene il materiale uniforme grigio chiaro delle piastrelle 60×60 cm, senza mappe. Le porte dei rack e la partizione restano trasparenti. L'involucro esterno viene impacchettato separatamente, conservando solo geometria, materiali e immagini PBR effettivamente usati: 347304 byte rispetto ai 4548944 byte della stanza completa.

## Sala riunioni condivisa

La nuova consegna mantiene 13 posti al tavolo, 6 nella lounge, 13 monitor e la lavagna dinamica 8×2,7m. Il canvas condiviso resta agganciato alla sola superficie dedicata. I materiali PBR incorporati e il vetro alpha0,12 sono conservati anche nella vista esterna; i vecchi riflessi geometrici sono assenti. La porta e il suo collider seguono la stessa rotazione e il vano ascensore rimane libero.

## Materiali e vano ascensore

I materiali glTF vengono clonati per l'istanza, conservando colore, normal map, rugosita, metallo, emissioni e trasparenza. Il mapper toon non sostituisce le finiture degli ambienti. La conversione colore del caricatore glTF viene conservata. I vetri non scrivono profondita e mantengono l'ordinamento trasparente. Le superfici dinamiche ricevono i canvas e i video dell'app.

Il riempimento luminoso interno e limitato a una luce ambiente e una direzionale per ambiente; il meteo e il ciclo esterno continuano a funzionare. Non viene introdotto un HDRI. I soffitti restano opachi. L'apertura Three X[7,2;9,8],Z[-13,3;-10,6] rimane libera nei GLB e nei collider; cabina, soglia e porte dell'ascensore sono costruite dal software.

## Importazione e verifiche

Da una consegna corrente verificata:

```text
python -B scripts/import-office.py --source <cartella-sala_ufficio>
python -B scripts/import-atrium.py --source <cartella-sala_atrio>
python -B scripts/import-server-room.py --source <cartella-sala_server>
python -B scripts/import-conference-room.py --source <cartella-sala_riunioni>
python -B scripts/test-industrial-glb.py
npm run typecheck
npm test
npm run build
node --test tests/browser/office-model.mjs
node --test tests/browser/industrial-spaces.mjs
node --test tests/browser/industrial-app.mjs
```

Gli importatori verificano gli inventari SHA-256 prima di scrivere output e registrano le impronte delle sorgenti. `--source` permette di usare una copia approvata senza sovrascrivere una consegna in lavorazione. La build usa gli asset runtime gia importati. Il test dell'app completa richiede una build aggiornata e crea soltanto un ufficio locale sintetico, senza agenti, accessi personali o runtime Docker.

Le verifiche del produttore restano distinte da quelle del runtime. Rendering, percorsi e test locali non attestano gli FPS sul PC dell'utente o l'esito del futuro collaudo sulla VM 112. L'implementazione locale si arresta prima della distribuzione richiesta separatamente.
