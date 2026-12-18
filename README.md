# Gobbo · Teleprompter

Teleprompter per il browser, pensato per leggere script di podcast e video da un PC Windows (Edge o Chrome). È una pagina statica: non ha server, non richiede account e gli script restano nel browser del computer su cui la si usa.

**Versione online:** https://pbenanti.github.io/teleprompter/

## Funzioni

- **Schermo intero** all'avvio del prompter (tasto `F` per entrare e uscire).
- **Avvio e pausa con la barra spaziatrice**; velocità con `↑` e `↓` (con `Maiusc` a passi più ampi) oppure scritta a mano nella barra dei comandi.
- **Scorrimento a voce** (`V`): il testo avanza alla parola pronunciata e aspetta quando ci si ferma o si improvvisa. Numeri e sigle vengono capiti comunque siano scritti, e le parole già lette si attenuano. Usa il riconoscimento vocale di Edge e Chrome e richiede Internet; in alternativa c'è la modalità «scorre mentre parlo», che misura solo il volume e funziona senza rete.
- **Libreria a cartelle**: importazione di singoli file o di una cartella intera del PC, anche per trascinamento.
- **Formati importabili**: Word `.docx`, testo `.txt`, Markdown `.md`, `.rtf`, OpenDocument `.odt`, PDF con testo selezionabile, `.html`.
- **Sincronizzazione** con una cartella del PC che stia dentro OneDrive, Dropbox o Google Drive: gli script vi vengono salvati come file `.html` e i documenti che vi si trovano compaiono nell'app.
- **Più voci**: i paragrafi che cominciano con `NOME:` in maiuscolo prendono un colore per ciascuna voce; la propria si può mettere in risalto.
- **Secondo schermo** (`O`): finestra con il solo testo per un altro monitor o per il vetro, con specchio indipendente.
- **Finestra flottante** (`P`): finestrella sempre in primo piano, da tenere accanto alla webcam.
- **Registrazione** (`R`) dell'audio in WAV non compresso (o compresso), oppure di audio e video, salvata nei Download. Microfono e telecamera (interna o esterna) si scelgono in un'unica finestra, con misuratore di livello e anteprima dal vivo; un dispositivo collegato in corsa viene segnalato.
- **Mixer** (`X`): pannello con livello, guadagno e muto per ogni microfono, ascolto in cuffia, secondo microfono su canale separato o mescolato, telecamera con anteprima. Un configuratore sceglie quali funzioni mostrare.
- **Pannelli flottanti**: impostazioni e mixer si spostano, si ridimensionano e restano aperti insieme sopra il testo.
- **Disposizioni**: un configuratore propone la sistemazione per sola lettura, registrazione audio o audio e video, su uno o due schermi; le disposizioni si salvano con un nome e si condividono come file.
- **Video**: risoluzione (720p, 1080p o il massimo della telecamera) e fotogrammi al secondo regolabili, con l'indicazione di ciò che la telecamera fornisce davvero; WAV separato allineato al filmato per il montaggio; anteprima spostabile, ridimensionabile e nascondibile (`C`) durante la lettura.
- **Aspetto configurabile**: carattere, dimensione, spessore, interlinea, allineamento, colori (predefinito: bianco su nero), margini, indicatore di lettura; ogni valore si può trascinare o scrivere. **Profili di formato** salvabili e richiamabili con un clic.
- **Durate e obiettivo**: nell'editor, durata stimata di ogni sezione accanto al titolo e tempo-obiettivo dello script, con avviso se lo si supera. La stima conta le sillabe e usa l'andatura della lingua in cui lo script è scritto (riconosciuta in automatico), e si tara da sola sulle letture complete.
- **Esportazione** in Word (`.docx`, Garamond, A4, giustificato) o testo semplice.
- **Pedali e controller**: i pulsanti si assegnano alle azioni come i tasti; la levetta sposta il testo.
- **Interfaccia** in italiano, inglese, francese, spagnolo e tedesco, con guida e script di benvenuto tradotti.
- **Specchio** orizzontale e verticale; cronometro, tempo rimanente, parole al minuto; calcolo della velocità dalla durata desiderata.
- **Sezioni** (`Pag ↑` / `Pag ↓`) e note di regia tra `[parentesi quadre]`.
- **Tasti riassegnabili** uno per uno; funzionano i telecomandi per presentazioni.
- **Telecomando** dal telefono (codice QR, collegamento diretto WebRTC) o da una seconda finestra sullo stesso PC.
- **Installabile** come app di Windows (PWA), utilizzabile senza connessione e con aggiornamento automatico; backup e ripristino in un file `.json`.

La guida completa è nell'app, alla voce *Guida e scorciatoie*.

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
| Scorrimento a voce | `V` |
| Registrazione | `R` |
| Anteprima della telecamera | `C` |
| Mixer | `X` |
| Secondo schermo | `O` |
| Finestra flottante | `P` |
| Azzera il cronometro | `T` |
| Mostra / nascondi i comandi | `H` |
| Impostazioni | `S` |
| Esci dal prompter | `Esc` |

Dalla libreria, `Ctrl` + `Invio` apre il prompter sullo script selezionato.

## Installazione su Windows

Aprire la versione online in Edge o Chrome e scegliere dal menu del browser «Installa Gobbo» (in Edge: *App › Installa questo sito come app*). L'app compare nel menu Start, si apre in una finestra propria e funziona anche offline.

## Telecomando

In *Impostazioni › Telecomando* si attiva il collegamento e compare un codice QR: inquadrandolo con il telefono si apre la pagina dei comandi. Il collegamento tra telefono e PC è diretto (WebRTC); per stabilirlo si usa il servizio pubblico di segnalazione di [PeerJS](https://peerjs.com/), che vede soltanto il codice della sessione. Il telecomando mostra anche il testo che scorre: viaggia direttamente dal PC al telefono sul canale cifrato, senza passare dal servizio di segnalazione né da altri server.

Chi preferisce un proprio server PeerJS può indicarlo dalla console del browser, sia sul PC sia sul telefono:

```js
localStorage.setItem('tp.peerServer', JSON.stringify({ host: 'esempio.org', port: 443, path: '/', secure: true }))
```

## Dati

Script e cartelle sono salvati in IndexedDB, le impostazioni in localStorage: restano legati al browser e al profilo in uso. Cancellare i dati di navigazione del sito li elimina, quindi conviene attivare la sincronizzazione con una cartella oppure scaricare ogni tanto il backup (*Backup e ripristino*).

Lo scorrimento a voce usa il riconoscimento vocale del browser: in Edge e Chrome l'audio del microfono viene inviato al servizio vocale del produttore del browser per essere trascritto. Le registrazioni restano invece sul PC.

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
- `js/render.js` — note, voci e parole del testo
- `js/voice.js`, `js/numbers.js` — scorrimento a voce, numeri in lettere
- `js/view.js`, `output.html` — secondo schermo e finestra flottante
- `js/recorder.js`, `js/pcm-worklet.js` — registrazione (WAV e compressa)
- `js/sync.js` — sincronizzazione con una cartella
- `js/pace.js` — stima delle durate: sillabe, lingua del testo, andatura per lingua
- `js/gamepad.js` — pedali e controller
- `js/docx-export.js` — esportazione in Word
- `js/i18n.js`, `js/lang/` — traduzione dell'interfaccia (la chiave di ogni frase è il testo italiano)
- `js/remote-host.js`, `remote.html`, `js/remote.js` — telecomando
- `sw.js`, `manifest.webmanifest` — app installabile e uso offline (l'app controlla da sola se i file online sono cambiati e si aggiorna; il nome della cache in `sw.js` va cambiato solo se cambia l'elenco dei file)

## Librerie incluse

Nella cartella `vendor/`, ciascuna con la propria licenza: [mammoth.js](https://github.com/mwilliamson/mammoth.js) 1.13 (BSD-2-Clause), [JSZip](https://stuk.github.io/jszip/) 3.10 (MIT), [PDF.js](https://mozilla.github.io/pdf.js/) 6.5 (Apache-2.0), [PeerJS](https://peerjs.com/) 1.5 (MIT), [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 2.0 (MIT).

## Licenza

© 2026 Paolo Benanti. Gobbo si può usare, copiare e modificare gratuitamente **solo per uso personale e amatoriale, senza scopo di lucro**. Ogni uso commerciale o professionale richiede una licenza scritta: **info@paolobenanti.com**. Il testo completo è nel file [LICENSE](LICENSE). Le librerie in `vendor/` restano sotto le licenze dei rispettivi autori.

Il progetto è indipendente e non ha alcun legame con Teleprompter Pro o con i suoi autori.
