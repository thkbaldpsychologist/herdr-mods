// What the Deploys window shows. EDIT THIS FILE: it ships empty, and the window then says so.
// Every deploy is a GitHub Actions workflow of the project: the credentials stay with GitHub or your own
// runners, this mod only starts a run with your `gh` login.

// The GitHub user or organization the repositories below belong to.
export const OWNER = "";
// Others whose repositories count as yours on the Code page (unpushed work, old branches).
export const OWNERS = [OWNER];

//   kind "live"  a push to the branch deploys by itself; "Deploy" runs the same workflow again
//   kind "app"   a release by hand, in one of the workflow's modes (its `mode` input)
// `site` and `stores` are what you open; `url` is what is asked whether it is up.
export const PROJECTS = [
  // { id: "web", kind: "live", name: "Website", where: "example.com", site: "https://example.com/", url: "https://example.com/health",
  //   repo: "website", branch: "main", file: "deploy.yml" },
  // { id: "app", kind: "app", name: "App", where: "App Store, Google Play", repo: "app", branch: "main", file: "release.yml",
  //   publish: "publish.yml",          // optional workflow that releases an approved iOS version (input: version)
  //   watch: "store-watch.yml",        // optional scheduled workflow whose log says what the stores say (see monitor.js parseStores)
  //   bundle: "com.example.app",
  //   stores: { ios: "https://apps.apple.com/app/id000000000", android: "https://play.google.com/store/apps/details?id=com.example.app" },
  //   consoles: { ios: "https://appstoreconnect.apple.com/", android: "https://play.google.com/console/" },
  //   modes: { test: ["Test build", "Testers only."], production: ["Production", "Submitted to both stores."] },
  //   hide: {} },                       // mode -> inputs that mean nothing in it
];

// Looked at over ssh: load, memory, disk. `host` is a name from ~/.ssh/config, `url` its control panel, if it has one.
export const MACHINES = [
  // { host: "my-server", name: "Server", about: "the website", url: "https://panel.example.com" },
];
// Repositories whose self-hosted runners are watched.
export const RUNNER_REPOS = [];
// Repositories whose scheduled workflows are watched.
export const JOB_REPOS = [...new Set(PROJECTS.map((p) => p.repo))];

// Optional: your hosting panel, at the foot of the window. `command` prints a JSON list of { name, status }.
export const PANEL = null; // { name: "Coolify", url: "https://panel.example.com", command: ["/path/to/status-script"] }
