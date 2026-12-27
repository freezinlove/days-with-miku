// A single anonymous read. No desktop preload, UI protocol, IPC handlers or
// user profile are loaded in this process.
import { app } from 'electron';
import { readDocument } from './web-document.js';

app.setPath('userData',process.env.MIKU_WEB_READER);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy','disable_non_proxied_udp');
app.on('window-all-closed',()=>{});
app.on('login',event=>event.preventDefault());
app.on('select-client-certificate',(event,_page,_url,_certs,choose)=>{ event.preventDefault(); choose(); });
process.once('disconnect',()=>app.exit(0));
process.once('message',async request=>{
  let reply;
  try {
    await app.whenReady();
    reply = await readDocument(request);
  } catch (error) {
    reply = {error:/^ERR_[A-Z0-9_]{1,48}$/.test(error.code) ? error.code : 'render'};
  }
  if (process.connected) process.send(reply,()=>app.exit(0));
});
