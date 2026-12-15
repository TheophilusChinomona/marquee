'use strict';
const https = require('node:https');
const fs = require('node:fs');
const crypto = require('node:crypto');

function startMedia(handle) {
  const dir = process.env.MARQUEE_MEDIA_TLS;
  if (!dir) return null;
  const key = fs.readFileSync(dir+'/key.pem');
  const cert = fs.readFileSync(dir+'/cert.pem');
  const certificate = new crypto.X509Certificate(cert);
  const hosts = process.env.MARQUEE_MEDIA_IPS.split(',').map(v=>v.trim());
  if (!hosts.length || hosts.some(ip=> !certificate.checkIP(ip))) throw Error('Media certificate IP mismatch');
  const port = 8445;
  const server = https.createServer({key, cert, minVersion:'TLSv1.2'}, async (req,res)=>{
    // The media listener has no API, web browser, credential, or redirect routes.
    if(req.method!=='GET' || !hosts.includes((req.headers.host||'').split(':')[0]) ||
      !/^\/stream(?:\.m3u8)?\?t=/.test(req.url)) {
      res.writeHead(404);res.end();return;
    }
    req.headers['x-forwarded-proto']='https';
    req.headers['x-forwarded-host']=req.headers.host;
    try {await handle(req,res);} catch {res.destroy();}
  });
  server.listen(port,'0.0.0.0');
  return {server, config:{hosts,port,certificate:certificate.raw.toString('base64')}};
}
module.exports = {startMedia};
