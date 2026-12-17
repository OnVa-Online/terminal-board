// Theme chosen in the page (Auto / Clair / Sombre), applied before the first paint.
// A file and not an inline script: the CSP (server/index.ts) allows scripts from 'self' only.
try{var t=localStorage.getItem("tb-theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}
