# Pubblicazione one-shot: configurazione

Un click su **Pubblica** genera il video (senza scaricarlo) e lo pubblica su YouTube Shorts e TikTok.
Tutto gratis. Si configura una volta sola, poi basta la **chiave di pubblicazione**, anche da un browser pulito
(per esempio un agente in cloud).

Come funziona: il sito resta su GitHub Pages ed è pubblico. I segreti stanno solo in un piccolo server tuo,
un Cloudflare Worker gratuito (cartella `worker/`). Il sito conosce solo l'indirizzo del server; tu (o l'agente)
dai la chiave di pubblicazione.

| Dove | Cosa contiene |
| --- | --- |
| Worker, secret | `PUBLISH_KEY`, `GOOGLE_CLIENT_SECRET`, `ZERNIO_API_KEY` |
| Worker, variabili | `GOOGLE_CLIENT_ID`, `ZERNIO_TIKTOK_ACCOUNT_ID`, `ALLOWED_ORIGINS` |
| Worker, KV `TRV_KV` | accesso YouTube (refresh token), stati OAuth temporanei |
| Sito, `js/config.js` | indirizzo del server (pubblico) |
| Browser | la chiave di pubblicazione (localStorage) |

Limiti gratuiti: YouTube 100 caricamenti al giorno; Zernio piano gratuito con 2 account e 15 video al giorno
per account; Cloudflare 100.000 richieste al giorno.

## 1. Cloudflare (il server)

1. Crea un account gratuito su <https://dash.cloudflare.com>.
2. **KV**: Storage & Databases → KV → Create → nome `TRV_KV`. Copia l'**ID** e mettilo in
   `worker/wrangler.toml` al posto di `REPLACE_WITH_KV_NAMESPACE_ID`, poi fai commit e push.
3. **Worker dal repository**: Workers & Pages → Create → Import a repository → collega GitHub e scegli questo
   repository. Root directory: `worker`. Il comando di deploy predefinito (`npx wrangler deploy`) va bene.
   Ogni push sul branch scelto rimette online il Worker.
4. Annota l'indirizzo del Worker, tipo `https://topfratmranks.<tuo-account>.workers.dev`.
5. **Chiave di pubblicazione**: generala in PowerShell (32 byte casuali, solo lettere e numeri). Il comando la
   copia negli appunti senza mostrarla:

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) | Set-Clipboard
   ```

   Conservala in un gestore di password. Non metterla nel repository, nel sito o nei prompt.
6. Worker → Settings → **Variables and Secrets** (non la pagina dentro Build: quelle valgono solo durante il build,
   il server non le vede e ogni chiave risulta errata):
   - **Secret** `PUBLISH_KEY` = la chiave del punto 5;
   - **Secret** `GOOGLE_CLIENT_SECRET` e **variabile** `GOOGLE_CLIENT_ID` (dal punto 2.5);
   - **Secret** `ZERNIO_API_KEY` e **variabile** `ZERNIO_TIKTOK_ACCOUNT_ID` (dal punto 3).
   `ALLOWED_ORIGINS` è già in `worker/wrangler.toml` (`https://kekkocoppola.github.io` e
   `http://localhost:8123`): se sposti il sito su un altro dominio, aggiungilo lì.

## 2. Google Cloud (YouTube)

1. <https://console.cloud.google.com> → nuovo progetto.
2. APIs & Services → Library → **YouTube Data API v3** → Enable.
3. Google Auth Platform → Branding: nome app ed email. Audience: **External**, poi **Publish app** per portarla
   **In production**. Non serve la verifica di Google: alla prima connessione vedrai l'avviso "app non verificata"
   (Avanzate → Vai a ...). Se la lasci in **Testing**, l'accesso scade dopo 7 giorni.
4. Data Access: aggiungi gli scope `youtube.upload` e `youtube.readonly`.
5. Clients → Create client → **Web application**. Authorized redirect URIs:
   `https://topfratmranks.<tuo-account>.workers.dev/youtube/callback`. Copia Client ID e Client secret nel Worker
   (punto 1.6).

## 3. Zernio (TikTok)

TikTok non dà la pubblicazione pubblica alle app personali senza una revisione che le rifiuta. Zernio pubblica
per te con la sua app approvata.

1. Account gratuito su <https://zernio.com>, poi collega il tuo account TikTok.
2. Settings → API Keys → crea una chiave → secret `ZERNIO_API_KEY` nel Worker.
3. ID dell'account TikTok: esegui `powershell -ExecutionPolicy Bypass -File worker\tools\zernio-spike.ps1 -CorsProbe`
   (chiede la chiave senza mostrarla) e copia l'`_id` dell'account TikTok in `ZERNIO_TIKTOK_ACCOUNT_ID`.
4. TikTok tramite Zernio pubblica in due modi soltanto: **Pubblico** oppure **Bozza** (finisci nell'app TikTok).
   Il link può arrivare dopo qualche minuto: il sito mostra "inviato, in pubblicazione".
5. Zernio API v1 è supportata fino al **7 marzo 2027**: entro quella data va aggiornato `worker/src/zernio.js`
   alla v2 (tutte le chiamate Zernio stanno lì).

## 4. Il sito

1. In `js/config.js`: `publishServer: 'https://topfratmranks.<tuo-account>.workers.dev'` e `publishing: true`.
   Commit e push: GitHub Pages pubblica la modifica.
2. Apri l'editor → sezione **Pubblicazione** → incolla la chiave. La riga di stato mostra canale YouTube e
   account TikTok.
3. **Collega YouTube** (una volta sola): si apre Google in una nuova scheda; accetta, poi torna all'editor.

## 5. Agente in cloud

- Metti la chiave in una **variabile d'ambiente** dell'ambiente cloud (per esempio `TRV_PUBLISH_KEY`), mai nel
  prompt.
- **La chiave non deve mai comparire nel testo dell'agente**: niente `echo` della variabile, niente valore scritto
  a mano in uno strumento del browser. Va passata dalla variabile al campo dentro uno script, per esempio con
  Playwright:

  ```js
  await page.fill('#pub-key', process.env.TRV_PUBLISH_KEY);
  ```

  oppure, prima di aprire la pagina, salvandola nella memoria del sito:

  ```js
  await page.addInitScript(k => localStorage.setItem('trv_publish_key', k), process.env.TRV_PUBLISH_KEY);
  ```

  Se lo script imposta `value` a mano, deve poi lanciare l'evento `input` (o `change`) sul campo.
- Sequenza: apri l'editor → importa le clip da link → compila titolo e didascalia → chiave come sopra → spunta
  `#tt-consent` → clicca **Pubblica** (`#btn-publish`) → leggi l'esito in `#publish-result` (una riga per
  piattaforma, con l'indirizzo del video quando c'è). Se una piattaforma fallisce, `#btn-publish-retry` reinvia lo
  stesso video solo a quella.
- Pubblica non scarica mai il file. Il bottone Genera invece lo scarica ancora.
- Nel browser dell'agente il video può uscire in WebM (registrazione in tempo reale) invece che MP4: prova almeno
  una volta TikTok in **Bozza** con quel browser.

## 6. Revoca

- Chiave rubata o condivisa per errore: cambia `PUBLISH_KEY` nel Worker; la vecchia smette subito di funzionare.
- YouTube: togli l'accesso da <https://myaccount.google.com/permissions>; poi, se vuoi, ricollega dall'editor.
- TikTok: scollega l'account in Zernio o revoca la chiave API Zernio.

## 7. Problemi comuni

| Messaggio | Causa | Soluzione |
| --- | --- | --- |
| Chiave di pubblicazione errata | chiave diversa da `PUBLISH_KEY` | ricopiala (spazi e a capo vengono tolti da soli) |
| Server non raggiungibile o dominio non autorizzato | indirizzo sbagliato in `publishServer`, Worker spento, o sito su un dominio assente da `ALLOWED_ORIGINS` | controlla l'indirizzo; aggiungi il dominio in `worker/wrangler.toml` |
| L'accesso a YouTube è scaduto o revocato | app Google in Testing (7 giorni) o accesso tolto | metti l'app In production e usa **Ricollega YouTube** |
| Quota giornaliera di caricamenti YouTube | più di 100 caricamenti in un giorno | riprova domani |
| TikTok non è configurato sul server | mancano `ZERNIO_API_KEY` o `ZERNIO_TIKTOK_ACCOUNT_ID` | aggiungili nel Worker |
