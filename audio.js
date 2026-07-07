// ============================================================
// ENERGY SOUND — função serverless (Vercel) + PROXY RESIDENCIAL
// ============================================================
// Mesma rota /audio?id= do worker, mas roda no Vercel (Node) usando a proxy residencial
// (o Vercel não pede cartão e o proxy funciona porque é Node). O IP do Vercel NÃO importa
// — o YouTube só vê a proxy.
//
// >>> A PROXY vai numa VARIÁVEL DE AMBIENTE no Vercel (Settings > Environment Variables):
//     PROXY_URL = http://usuario:senha@ip:porta
// O valor abaixo é só o fallback (deixe placeholder se o repo for PÚBLICO, pra não vazar).
const PROXY_URL = process.env.PROXY_URL || "http://mover:Kd83jfL92@189.14.178.120:8080";
// ============================================================


const https = require("https");
const { HttpsProxyAgent } = require("https-proxy-agent");

const agent = new HttpsProxyAgent(PROXY_URL);
const VERSION = "energy-sound-vercel v1";
const YT_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";

const CLIENTS = [
  { name: "IOS", num: "5", ver: "20.10.4",
    ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_2_1 like Mac OS X)",
    extra: { deviceModel: "iPhone16,2", osVersion: "18.2.1.22C161" } },
  { name: "ANDROID_VR", num: "28", ver: "1.57.29",
    ua: "com.google.android.apps.youtube.vr.oculus/1.57.29 (Linux; U; Android 12L; Quest 3 Build/SQ3A.220605.009.A1) gzip",
    extra: { deviceModel: "Quest 3", androidSdkVersion: 32 } },
];

function proxyRequest(urlStr, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      { hostname: u.hostname, port: 443, path: u.pathname + u.search, method, headers, agent },
      resolve
    );
    req.on("error", reject);
    req.setTimeout(30000, () => req.destroy(new Error("timeout")));
    if (body) req.write(body);
    req.end();
  });
}

function readAll(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    res.on("data", (c) => chunks.push(c));
    res.on("end", () => resolve(Buffer.concat(chunks)));
    res.on("error", reject);
  });
}

async function resolveAudio(videoId) {
  let note = "?";
  for (const cl of CLIENTS) {
    try {
      const client = Object.assign({ clientName: cl.name, clientVersion: cl.ver, hl: "en", gl: "US" }, cl.extra);
      const body = JSON.stringify({ videoId, context: { client }, contentCheckOk: true, racyCheckOk: true });
      const res = await proxyRequest("https://www.youtube.com/youtubei/v1/player?key=" + YT_KEY, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": cl.ua,
          "X-YouTube-Client-Name": cl.num,
          "X-YouTube-Client-Version": cl.ver,
        },
        body,
      });
      if (res.statusCode !== 200) { note = "http " + res.statusCode; res.resume(); continue; }
      const data = JSON.parse((await readAll(res)).toString());
      const fmts = (data.streamingData && data.streamingData.adaptiveFormats) || [];
      const best =
        fmts.find((f) => f.itag === 140 && f.url) ||
        fmts.filter((f) => (f.mimeType || "").indexOf("audio/") === 0 && f.url)
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
      if (best && best.url) return { url: best.url, ua: cl.ua };
      note = (data.playabilityStatus || {}).status || "?";
    } catch (e) { note = String((e && e.message) || e); }
  }
  throw new Error("no audio url (" + note + ")");
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");

  if (req.method === "OPTIONS") { res.status(204).end(); return; }

  const id = req.query && req.query.id;
  if (!id) { res.setHeader("Content-Type", "text/plain"); res.status(200).end(VERSION); return; } // health
  if (!/^[\w-]{11}$/.test(id)) { res.status(400).end("bad id"); return; }

  try {
    const { url, ua } = await resolveAudio(id);
    // O googlevideo EXIGE um header Range — sem ele, vídeo popular/gated devolve 403.
    // Se o cliente não mandou Range, forçamos "bytes=0-".
    const headers = { "User-Agent": ua, "Range": req.headers.range || "bytes=0-" };

    let up = await proxyRequest(url, { headers });
    if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location) {
      up.resume();
      up = await proxyRequest(up.headers.location, { headers });
    }

    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", up.headers["content-type"] || "audio/mp4");
    res.setHeader("Cache-Control", "no-store");
    if (up.headers["content-length"]) res.setHeader("Content-Length", up.headers["content-length"]);
    if (up.headers["content-range"]) res.setHeader("Content-Range", up.headers["content-range"]);
    res.status(up.statusCode);

    // mantém a função viva até o stream terminar (serverless)
    await new Promise((resolve, reject) => {
      up.on("end", resolve);
      up.on("error", reject);
      up.pipe(res);
    });
  } catch (e) {
    if (!res.headersSent) res.status(502);
    res.end("resolve failed: " + ((e && e.message) || e));
  }
};
