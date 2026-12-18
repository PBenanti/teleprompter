# Gobbo · Teleprompter

Teleprompter per il browser, pensato per leggere script di podcast e video da un PC Windows (Edge o Chrome). È una pagina statica: non ha server, non richiede account e gli script restano nel browser del computer su cui la si usa.

**Versione online:** https://pbenanti.github.io/teleprompter/

## Funzioni

- **Schermo intero** all'avvio del prompter (tasto `F` per entrare e uscire).
- **Avvio e pausa con la barra spaziatrice**; velocità con `↑` e `↓` (con `Maiusc` a passi più ampi), anche mentre il testo scorre.
- **Libreria a cartelle**: importazione di singoli file o di una cartella intera del PC (le sottocartelle diventano cartelle dell'app), anche per trascinamento.
- **Formati importabili**: Word `.docx`, testo `.txt`, Markdown `.md`, `.rtf`, OpenDocument `.odt`, PDF con testo selezionabile, `.html`. Grassetti, corsivi e titoli vengono conservati.
- **Aspetto configurabile**: tipo di carattere (anche quelli installati nel PC), dimensione, spessore, interlinea, spaziatura, allineamento, maiuscolo; colori di testo, sfondo, titoli e note (predefinito: bianco su nero); margini sinistro e destro; indicatore di lettura (freccia o linea) con altezza regolabile e attenuazione del testo lontano.
- **Specchio** orizzontale e verticale per i vetri dei gobbi.
- **Cronometro**, tempo rimanente, stima delle parole al minuto, barra di avanzamento; calcolo della velocità a partire dalla durata desiderata.
- **Sezioni**: i titoli sono punti di salto (`Pag ↑` / `Pag ↓`). Il testo tra `[parentesi quadre]` è mostrato in un altro colore, per le note di regia.
- **Tasti riassegnabili** uno per uno; funzionano i telecomandi per presentazioni.
- **Telecomando** dal telefono (codice QR, collegamento diretto WebRTC) o da una seconda finestra sullo stesso PC.
- **Installabile** come app di Windows (PWA), utilizzabile senza connessione e con aggiornamento automatico; backup e ripristino in un file `.json`.

## Tasti predefiniti

| Azione | Tasto |
| --- | --- |
| Avvia / pausa | Barra spaziatrice |
| Più veloce / più lento | `↑` / `↓` (con `Maiusc`: passo ampio) |
| Indietro / avanti | `←` / `→` |
| Sezione precedente / successiva | `Pag ↑` / `Pag ↓` |
| Inizio / fine | `Home` / `Fine` |
| Schermo intero | `F` |
| Specchio | `M` |
| Carattere più grande / più piccolo | `+` / `-` |
| Margini più larghi / più stretti | `Ctrl` + `→` / `Ctrl` + `←` |
| Indicatore più in alto / più in basso | `Alt` + `↑` / `Alt` + `↓` |
| Azzera il cronometro | `T` |
| Mostra / nascondi i comandi | `H` |
| Impostazioni | `S` |
| Esci dal prompter | `Esc` |

Dalla libreria, `Ctrl` + `Invio` apre il prompter sullo script selezionato.

## Installazione su Windows

Aprire la versione online in Edge o Chrome e scegliere dal menu del browser «Installa Gobbo» (in Edge: *App › Installa questo sito come app*). L'app compare nel menu Start, si apre in una finestra propria e funziona anche offline.

## Telecomando

In *Impostazioni › Telecomando* si attiva il collegamento e compare un codice QR: inquadrandolo con il telefono si apre la pagina dei comandi. Il collegamento tra telefono e PC è diretto (WebRTC); per stabilirlo si usa il servizio pubblico di segnalazione di [PeerJS](https://peerjs.com/), che vede soltanto il codice della sessione. Il testo degli script non lascia mai il PC: il telecomando riceve solo titolo, tempi e velocità.

Chi preferisce un proprio server PeerJS può indicarlo dalla console del browser, sia sul PC sia sul telefono:

```js
localStorage.setItem('tp.peerServer', JSON.stringify({ host: 'esempio.org', port: 443, path: '/', secure: true }))
```

## Dati

Script e cartelle sono salvati in IndexedDB, le impostazioni in localStorage: restano legati al browser e al profilo in uso. Cancellare i dati di navigazione del sito li elimina, quindi conviene scaricare ogni tanto il backup (*Backup e ripristino*).

## Sviluppo

Nessuna compilazione: sono file statici con moduli ES.

```
python -m http.server 8000
```

e poi `http://localhost:8000`. La struttura:

- `index.html`, `css/app.css` — interfaccia
- `js/app.js` — libreria, editor, impostazioni, tastiera
- `js/prompter.js` — motore di scorrimento
- `js/importers.js` — conversione dei formati
- `js/settings.js`, `js/store.js`, `js/util.js` — impostazioni, archivio, sanificazione
- `js/remote-host.js`, `remote.html`, `js/remote.js` — telecomando
- `sw.js`, `manifest.webmanifest` — app installabile e uso offline (l'app controlla da sola se i file online sono cambiati e si aggiorna; il nome della cache in `sw.js` va cambiato solo se cambia l'elenco dei file)

## Librerie incluse

Nella cartella `vendor/`, ciascuna con la propria licenza: [mammoth.js](https://github.com/mwilliamson/mammoth.js) 1.13 (BSD-2-Clause), [JSZip](https://stuk.github.io/jszip/) 3.10 (MIT), [PDF.js](https://mozilla.github.io/pdf.js/) 6.5 (Apache-2.0), [PeerJS](https://peerjs.com/) 1.5 (MIT), [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 2.0 (MIT).

## Licenza

© 2026 Paolo Benanti. Gobbo si può usare, copiare e modificare gratuitamente **solo per uso personale e amatoriale, senza scopo di lucro**. Ogni uso commerciale o professionale richiede una licenza scritta: **info@paolobenanti.com**. Il testo completo è nel file [LICENSE](LICENSE). Le librerie in `vendor/` restano sotto le licenze dei rispettivi autori.

Il progetto è indipendente e non ha alcun legame con Teleprompter Pro o con i suoi autori.
