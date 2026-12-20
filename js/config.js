// TopRankVids configuration.
//
// publishServer — address of your publish server (the Cloudflare Worker in worker/),
// e.g. 'https://topfratmranks.<account>.workers.dev'. It is public: every secret stays
// on the server. Setup guide: docs/PUBLISHING_SETUP.md
//
// publishing — false shows publishing as "coming soon": the section and the
// Publish button stay visible but can't be used. Set to true to turn it on.
window.TRV_CONFIG = {
  publishServer: 'https://topfratmranks.ytvroker.workers.dev',
  publishing: true
};
