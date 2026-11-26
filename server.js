const express = require('express');
const http = require('http');
const WebSocket = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// rooms: { pin: Set<ws> }
const rooms = {};

function broadcastStats(pin) {
  const clients = rooms[pin] ? rooms[pin].size : 0;
  const statsMsg = JSON.stringify({ type: 'stats', clients });
  for (const c of rooms[pin] || []) {
    if (c.readyState === WebSocket.OPEN) {
      c.send(statsMsg);
    }
  }
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const pin = msg.pin;
    
    // Al unirse a la sala por primera vez
    if (pin && !ws.pin) {
      ws.pin = pin;
      if (!rooms[pin]) {
        rooms[pin] = new Set();
      }
      rooms[pin].add(ws);
      // Enviar stats a todos en la sala
      broadcastStats(pin);
    }

    // Isolated, addressed classroom fallback media. No recording or persistence.
    if (ws.pin === 'megumi-classroom-v8' && msg.pin === ws.pin) {
      if (msg.type === 'classroom-register') {
        if (typeof msg.id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(msg.id)) ws.classroomId = msg.id;
        return;
      }
      if (msg.type === 'classroom-media') {
        if (!ws.classroomId || typeof msg.to !== 'string' || !['image','audio'].includes(msg.kind) || typeof msg.data !== 'string' || msg.data.length > 120000) return;
        const now=Date.now();
        if (!ws.mediaRate || now-ws.mediaRate.start>1000) ws.mediaRate={start:now,count:0};
        if (++ws.mediaRate.count>100) return;
        for(const c of rooms[ws.pin]||[]) {
          if(c!==ws && c.classroomId===msg.to && c.readyState===WebSocket.OPEN && c.bufferedAmount<500000) c.send(JSON.stringify({type:'classroom-media',from:ws.classroomId,kind:msg.kind,data:msg.data}));
        }
        return;
      }
    }
    switch (msg.type) {
      case 'ping':
        if (ws.pin) broadcastStats(ws.pin);
        break;

      case 'chat':
        if (ws.pin) {
          const chatMsg = JSON.stringify({
            type: 'chat',
            user: msg.user,
            text: msg.text,
            time: Date.now(),
            pin: ws.pin
          });
          for (const c of rooms[ws.pin]) {
            if (c.readyState === WebSocket.OPEN) {
              c.send(chatMsg);
            }
          }
        }
        break;

      case 'signal':
        if (ws.pin) {
          // reenviar a todos menos al emisor
          const enriched = JSON.stringify({ ...msg, pin: ws.pin });
          for (const c of rooms[ws.pin]) {
            if (c !== ws && c.readyState === WebSocket.OPEN) {
              c.send(enriched);
            }
          }
        }
        break;

      default:
        // otros tipos ignorados
        break;
    }
  });

  ws.on('close', () => {
    if (ws.pin && rooms[ws.pin]) {
      rooms[ws.pin].delete(ws);
      if (rooms[ws.pin].size === 0) {
        delete rooms[ws.pin];
      } else {
        broadcastStats(ws.pin);
      }
    }
  });
});


// Optional LiveKit Cloud token service for Megumi Chinese Studio.
// Disabled until the three LiveKit environment variables are configured.
const crypto = require('crypto');
const classroomOrigin = 'https://rafgim2.github.io';
const classroomLimit = new Map();
app.use('/megumi-video', (req,res,next) => {
  if(req.headers.origin === classroomOrigin) {
    res.setHeader('Access-Control-Allow-Origin', classroomOrigin);
    res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Content-Type');
  }
  res.setHeader('Cache-Control','no-store');
  if(req.method==='OPTIONS') return res.sendStatus(204);
  next();
});
app.get('/megumi-video/status',(req,res)=>{
  res.json({enabled:!!(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET)});
});
app.post('/megumi-video/token',express.json({limit:'2kb'}),(req,res)=>{
  const {LIVEKIT_URL:url,LIVEKIT_API_KEY:key,LIVEKIT_API_SECRET:secret}=process.env;
  if(!url||!key||!secret)return res.status(503).json({error:'LiveKit todavía no configurado'});
  if(req.headers.origin!==classroomOrigin)return res.sendStatus(403);
  const name=String(req.body?.name||'').trim().slice(0,60);
  if(!name)return res.status(400).json({error:'Nombre requerido'});
  const now=Date.now(), ip=req.socket.remoteAddress||'unknown';
  for(const [k,v] of classroomLimit)if(now-v.start>60000)classroomLimit.delete(k);
  const limit=classroomLimit.get(ip)||{start:now,count:0};
  if(++limit.count>60)return res.sendStatus(429);
  classroomLimit.set(ip,limit);
  const identity=crypto.randomUUID();
  const timestamp=Math.floor(now/1000);
  const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  const unsigned=b64({alg:'HS256',typ:'JWT'})+'.'+b64({iss:key,sub:identity,name,nbf:timestamp-5,exp:timestamp+600,video:{room:'megumi-chinese-studio',roomJoin:true,canPublish:true,canSubscribe:true,canPublishData:false}});
  const token=unsigned+'.'+crypto.createHmac('sha256',secret).update(unsigned).digest('base64url');
  res.json({url,token});
});

app.use(express.static('public'));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Servidor WebSocket activo en el puerto ${PORT}`);
});
