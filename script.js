const $=s=>document.querySelector(s),voices=[{type:'flute',color:'#abd9b7',level:.45,on:true},{type:'bell',color:'#b8a4df',level:.55,on:true},{type:'pad',color:'#e4a6bd',level:.3,on:true}];
const defs=[['REVERB','#dcdf96',['Size','Decay','Mix'],[.6,.6,.25]],['CHORUS','#a9bdeb',['Rate','Depth','Mix'],[.3,.5,.3]],['DELAY / ECHO','#ecad77',['Time','Feedback','Mix'],[.35,.35,.3]],['EASING','#d4a0d0',['Curve','Duration'],[.65,.5]],['DISTORTION','#e58b79',['Drive','Mix'],[.35,.4]],['LOW-PASS FILTER','#a3c6a1',['Cutoff','Resonance'],[.7,.15]],['HIGH-PASS FILTER','#8dc8c7',['Cutoff','Resonance'],[.15,.1]],['TREMOLO','#e6c882',['Rate','Depth'],[.4,.5]],['VIBRATO','#b0a4eb',['Rate','Depth'],[.4,.3]],['FLANGER','#87b7df',['Rate','Depth','Feedback'],[.3,.4,.3]],['BITCRUSHER','#d79ba7',['Bit depth','Downsample'],[.6,.25]],['STEREO PAN','#b9ce89',['Position','Width'],[.5,.7]]].map((d,i)=>({name:d[0],color:d[1],labels:d[2],p:d[3],on:false}));
voices.forEach((v,i)=>{
const el=document.createElement('div');el.className='voice';el.style.setProperty('--c',v.color);
el.innerHTML=`<div class="voice-title"><button class="voice-open" aria-expanded="false" aria-label="Настроить голос ${i+1}">VOICE 0${i+1}</button><button class="wave-tag" aria-label="Выбрать тембр голоса ${i+1}">${v.type.toUpperCase()}</button><button class="power" aria-label="Включить голос ${i+1}" aria-pressed="true">●</button></div><div class="voice-controls"><label>Level <output>${Math.round(v.level*100)}%</output><input aria-label="Громкость голоса ${i+1}" type="range" min="0" max="1" step=".01" value="${v.level}"></label></div>`;
$('#voices').append(el);
el.querySelector('.voice-open').onclick=e=>{const open=el.classList.toggle('expanded');e.currentTarget.setAttribute('aria-expanded',open)};
el.querySelector('.power').onclick=e=>{v.on=!v.on;e.currentTarget.classList.toggle('off',!v.on);e.currentTarget.setAttribute('aria-pressed',v.on)};
function wave(type){v.type=type;el.querySelector('.wave-tag').textContent=type.toUpperCase()}
el.querySelector('.wave-tag').onclick=()=>{const types=['flute','bell','pad'];wave(types[(types.indexOf(v.type)+1)%types.length])};
el.querySelector('input').oninput=e=>{v.level=+e.target.value;el.querySelector('output').textContent=Math.round(v.level*100)+'%'};
});
defs.forEach((f,i)=>{let el=document.createElement('div');el.className='effect'+(f.on?' on':'');el.style.setProperty('--c',f.color);el.innerHTML=`<div class="effect-head"><button class="name" aria-expanded="false" aria-pressed="${f.on}">${f.name}</button></div><div class="params">${f.labels.map((p,j)=>`<label>${p}<output>${Math.round(f.p[j]*100)}%</output><input aria-label="${f.name} ${p}" data-j="${j}" type="range" min="0" max="1" step=".01" value="${f.p[j]}"></label>`).join('')}</div>`;$('#effects').append(el);el.querySelector('.name').onclick=e=>{f.on=!f.on;el.classList.toggle('on',f.on);el.classList.toggle('expanded',f.on);e.currentTarget.setAttribute('aria-pressed',f.on);e.currentTarget.setAttribute('aria-expanded',f.on);update();plant(60+i)};el.querySelectorAll('input').forEach(x=>x.oninput=()=>{f.p[x.dataset.j]=+x.value;x.previousElementSibling.textContent=Math.round(x.value*100)+'%';update();if(Math.random()<.12)plant(60+i)} )});
let sceneDirty=true;
let ctx,master,analyser,input,nodes={},lfos=[],playing=false,timer,step=0,audioReady,activeNotes=new Set(),audioEpoch=0;const fx=i=>defs[i].on?defs[i].p:null;
function gain(n=1){let g=ctx.createGain();g.gain.value=n;return g}function mod(param,rate,depth){let o=ctx.createOscillator(),g=gain(depth);o.frequency.value=rate;o.connect(g).connect(param);o.start();lfos.push(o);return {o,g}}
async function audio(){
if(audioReady){await audioReady;await ctx.resume();return}
const AudioEngine=window.AudioContext||window.webkitAudioContext;
if(!AudioEngine)throw new Error('Этот браузер не поддерживает Web Audio');
ctx=new AudioEngine();
// Resume synchronously from the click, before loading any asynchronous modules.
const resumed=ctx.resume();
audioReady=(async()=>{input=gain(.9);let last=input;function serial(n){last.connect(n);last=n}nodes.dist=ctx.createWaveShaper();serial(nodes.dist);nodes.low=ctx.createBiquadFilter();nodes.low.type='lowpass';serial(nodes.low);nodes.high=ctx.createBiquadFilter();nodes.high.type='highpass';serial(nodes.high);
// Sample quantization and sample-and-hold, both controlled independently.
nodes.crushInput=last;
const processor=`class Crush extends AudioWorkletProcessor{static get parameterDescriptors(){return [{name:'bits',defaultValue:16},{name:'hold',defaultValue:1}]}constructor(){super();this.n=0;this.v=[]}process(ins,outs,p){let a=ins[0],b=outs[0];if(!a[0])return true;for(let j=0;j<(b[0]?.length||0);j++){let tick=this.n++%Math.max(1,Math.round(p.hold[0]))===0;for(let c=0;c<b.length;c++){if(tick){let q=2**p.bits[0];this.v[c]=Math.round((a[c]?.[j]||0)*q)/q}b[c][j]=this.v[c]||0}}return true}}registerProcessor('crush',Crush)`;if(ctx.audioWorklet && window.AudioWorkletNode){
let url=URL.createObjectURL(new Blob([processor],{type:'text/javascript'}));
try{await ctx.audioWorklet.addModule(url);nodes.crush=new AudioWorkletNode(ctx,'crush');serial(nodes.crush)}
catch(error){console.warn('Using compatible bitcrusher',error)}finally{URL.revokeObjectURL(url)}
}
if(!nodes.crush){
// Compatibility path for browsers that cannot load AudioWorklet from this origin.
let crush=ctx.createScriptProcessor(1024,2,2),counter=0,held=[0,0];
crush.onaudioprocess=e=>{let p=fx(10),q=2**(p?2+Math.round(p[0]*14):16),hold=p?1+Math.round(p[1]*30):1;
let ins=[e.inputBuffer.getChannelData(0),e.inputBuffer.getChannelData(1)];
let outs=[e.outputBuffer.getChannelData(0),e.outputBuffer.getChannelData(1)];
for(let i=0;i<outs[0].length;i++){let tick=counter++%hold===0;for(let ch=0;ch<2;ch++){if(tick)held[ch]=Math.round(ins[ch][i]*q)/q;outs[ch][i]=held[ch]}}};
nodes.crush=crush;serial(crush);
}
nodes.crushOutput=gain();last.connect(nodes.crushOutput);last=nodes.crushOutput;nodes.crushConnected=true;
function parallel(name,max=2){let dry=gain(),wet=gain(0),out=gain(),delay=ctx.createDelay(max),feedback=gain();last.connect(dry).connect(out);last.connect(delay).connect(wet).connect(out);delay.connect(feedback).connect(delay);last=out;nodes[name]={dry,wet,delay,feedback};return nodes[name]}
let ch=parallel('chorus');nodes.chmod=mod(ch.delay.delayTime,.6,.003);let fl=parallel('flanger');nodes.flmod=mod(fl.delay.delayTime,.3,.002);parallel('delay',4);
let rev={conv:ctx.createConvolver(),wet:gain(0),out:gain()};last.connect(rev.out);last.connect(rev.conv).connect(rev.wet).connect(rev.out);last=rev.out;nodes.rev=rev;nodes.trem=gain(1);serial(nodes.trem);nodes.trmod=mod(nodes.trem.gain,4,0);nodes.pan=ctx.createStereoPanner();serial(nodes.pan);nodes.panmod=mod(nodes.pan.pan,.15,0);let comp=ctx.createDynamicsCompressor();comp.threshold.value=-16;serial(comp);analyser=ctx.createAnalyser();analyser.fftSize=2048;serial(analyser);master=gain(+$('#volume').value);serial(master);master.connect(ctx.destination);$('#freq').textContent=`${ctx.sampleRate/1000} kHz / STEREO`;update();await resumed;})();try{await audioReady;await ctx.resume()}catch(e){audioReady=null;ctx.close();ctx=null;throw e}}
let impulseKey='',distortionKey='';function update(){sceneDirty=true; $('#activecount').textContent=defs.filter(f=>f.on).length+' ACTIVE';if(!ctx||!nodes.pan)return;let p=fx(4),nextDistortionKey=p?p.join(): 'off';if(nextDistortionKey!==distortionKey){distortionKey=nextDistortionKey;let curve=new Float32Array(2048),k=p?p[0]*80:0;for(let i=0;i<curve.length;i++){let x=i*2/(curve.length-1)-1;curve[i]=p?x*(1-p[1])+Math.tanh(x*(1+k))*p[1]:x}nodes.dist.curve=p?curve:null;}p=fx(5);nodes.low.frequency.setTargetAtTime(p?80*Math.pow(250,p[0]):22000,ctx.currentTime,.03);nodes.low.Q.value=p?p[1]*18:0;p=fx(6);nodes.high.frequency.setTargetAtTime(p?20*Math.pow(500,p[0]):10,ctx.currentTime,.03);nodes.high.Q.value=p?p[1]*18:0;p=fx(10);if(Boolean(p)!==nodes.crushConnected){nodes.crushInput.disconnect();nodes.crush.disconnect();if(p){nodes.crushInput.connect(nodes.crush);nodes.crush.connect(nodes.crushOutput)}else nodes.crushInput.connect(nodes.crushOutput);nodes.crushConnected=Boolean(p)}if(nodes.crush?.parameters){nodes.crush.parameters.get('bits').value=p?2+Math.round(p[0]*14):16;nodes.crush.parameters.get('hold').value=p?1+Math.round(p[1]*30):1}for(let [id,name] of [[1,'chorus'],[2,'delay'],[9,'flanger']]){p=fx(id);let n=nodes[name];n.wet.gain.value=p?(id===2?p[2]:id===1?p[2]:.5):0;n.dry.gain.value=1;if(id===2){n.delay.delayTime.setTargetAtTime(.05+defs[id].p[0]*1.3,ctx.currentTime,.03);n.feedback.gain.value=p?p[1]*.82:0}else{n.delay.delayTime.value=id===1?.018:.006;let m=nodes[id===1?'chmod':'flmod'];m.o.frequency.value=.1+defs[id].p[0]*3;m.g.gain.value=.0001+defs[id].p[1]*(id===1?.009:.004);n.feedback.gain.value=id===9&&p?p[2]*.75:0}}p=fx(0);nodes.rev.wet.gain.value=p?p[2]*.7:0;let key=defs[0].p.slice(0,2).join();if(p&&key!==impulseKey){impulseKey=key;let t=.3+defs[0].p[0]*4,buf=ctx.createBuffer(2,ctx.sampleRate*t,ctx.sampleRate);for(let c=0;c<2;c++){let a=buf.getChannelData(c);for(let i=0;i<a.length;i++)a[i]=(Math.random()*2-1)*Math.pow(1-i/a.length,1+defs[0].p[1]*5)}nodes.rev.conv.buffer=buf}p=fx(7);nodes.trem.gain.value=p?1-p[1]*.45:1;nodes.trmod.g.gain.value=p?p[1]*.45:0;nodes.trmod.o.frequency.value=.5+defs[7].p[0]*12;p=fx(11);nodes.pan.pan.setTargetAtTime(p?(p[0]-.5)*1.8:0,ctx.currentTime,.03);nodes.panmod.g.gain.value=p?p[1]*.1:0}
// Three pitched, gentle timbres. All sound comes from oscillators.
const softTimbres={
  flute:{attack:.12,release:1.55,partials:[{ratio:1,level:.24},{ratio:2,level:.035}]},
  bell:{attack:.025,release:2.5,partials:[{ratio:1,level:.22},{ratio:2,level:.055},{ratio:3,level:.018}]},
  pad:{attack:.65,release:2.8,partials:[{ratio:.5,level:.14,cents:-3},{ratio:1,level:.10,cents:3}]}
};
function playSoftVoice(voice,frequency,time){
  const preset=softTimbres[voice.type];
  for(const partial of preset.partials){
    const oscillator=ctx.createOscillator(),envelope=gain(0);
    oscillator.type='sine';
    oscillator.frequency.value=frequency*partial.ratio;
    oscillator.detune.value=partial.cents||0;
    const peak=voice.level*partial.level,end=time+preset.attack+preset.release;
    // Smooth amplitude curves, fixed musical pitch: no chirps or pitch drops.
    envelope.gain.setValueAtTime(0,time);
    envelope.gain.linearRampToValueAtTime(peak,time+preset.attack);
    envelope.gain.exponentialRampToValueAtTime(.00001,end);
    envelope.gain.linearRampToValueAtTime(0,end+.04);
    oscillator.connect(envelope).connect(input);
    let vibrato;
    if(fx(8))vibrato=mod(oscillator.detune,1+defs[8].p[0]*10,defs[8].p[1]*35);
    activeNotes.add(oscillator);
    oscillator.onended=()=>{
      activeNotes.delete(oscillator);oscillator.disconnect();envelope.disconnect();
      if(vibrato){vibrato.o.stop();vibrato.o.disconnect();vibrato.g.disconnect();lfos=lfos.filter(o=>o!==vibrato.o)}
    };
    oscillator.start(time);oscillator.stop(end+.06);
  }
}
async function note(midi=60){
  if(document.hidden)return;const epoch=audioEpoch;
  try{
    await audio();
    if(epoch!==audioEpoch||document.hidden){if(ctx?.state==='running')void ctx.suspend();return}
    master.gain.setTargetAtTime(+$('#volume').value,ctx.currentTime,.02);
    if(activeNotes.size>40)return;
    const t=ctx.currentTime+.015,frequency=440*2**((midi-69)/12);
    for(const v of voices){
      if(!v.on||v.level===0)continue;
      playSoftVoice(v,frequency,t);
    }
    plant(midi);wakeFrame();
  }catch(e){$('#status').textContent='AUDIO ERROR — '+e.message;console.error(e)}
}

const notes=[60,62,64,67,69,72,74,76],letters='ASDFGHJK';notes.forEach((n,i)=>{let b=document.createElement('button');b.textContent=letters[i];b.className='chip '+['pink','blue','yellow','mint','orange','blue','pink','mint'][i];b.setAttribute('aria-label','Play '+n);b.onpointerdown=()=>note(n);$('#keys').append(b)});addEventListener('keydown',e=>{if(e.repeat||/INPUT|SELECT/.test(e.target.tagName))return;let i=letters.indexOf(e.key.toUpperCase());if(i>=0){note(notes[i]);$('#keys').children[i].classList.add('down')}});addEventListener('keyup',()=>document.querySelectorAll('.down').forEach(x=>x.classList.remove('down')));function tick(){if(!playing)return;note([60,64,67,69,67,64,62,60,57,60,64,67,64,62,60,57][step++%16]);timer=setTimeout(tick,60000/$('#bpm').value)}$('#play').onclick=async()=>{if(playing||document.hidden)return;const epoch=audioEpoch;try{await audio();if(epoch!==audioEpoch||document.hidden){if(ctx?.state==='running')void ctx.suspend();return}if(ctx.state!=='running')throw new Error('Нажми Play ещё раз для разрешения звука');master.gain.setTargetAtTime(+$('#volume').value,ctx.currentTime,.02);playing=true;$('#play').textContent='PLAYING';$('#status').textContent='THE GARDEN IS SINGING';tick()}catch(e){$('#status').textContent=e.message;$('#audiolevel').textContent='Не удалось включить звук';console.error(e)}};$('#stop').onclick=()=>stopAudio();$('#volume').oninput=e=>{if(master)master.gain.setTargetAtTime(+e.target.value,ctx.currentTime,.02)};$('#bpm').oninput=e=>$('#bpmout').textContent=e.target.value+' BPM';$('#seed').onclick=()=>note(notes[Math.floor(Math.random()*8)]);

// A hidden preview must not keep its sequencer or audio output alive.
function stopAudio(close=false){
  audioEpoch++;playing=false;clearTimeout(timer);timer=undefined;
  $('#play').textContent='PLAY';$('#status').textContent='THE GARDEN IS RESTING';
  $('#audiolevel').textContent='Звук выключен';
  if(ctx){
    if(master){master.gain.cancelScheduledValues(ctx.currentTime);master.gain.setValueAtTime(0,ctx.currentTime)}
    for(const oscillator of activeNotes){try{oscillator.stop();oscillator.disconnect()}catch{}}
    activeNotes.clear();
    if(ctx.state!=='closed')void (close?ctx.close():ctx.suspend()).catch(()=>{});
  }
  if(close){ctx=null;audioReady=null;nodes={};lfos=[];master=null;analyser=null;impulseKey='';distortionKey=''}
}
addEventListener('pagehide',()=>stopAudio(true));
addEventListener('beforeunload',()=>stopAudio(true));

const canvas=$('#garden'),c=canvas.getContext('2d'),signal=$('#signal'),sc=signal.getContext('2d');let plants=[],w,h,sw,sh;function resize(){let d=Math.min(devicePixelRatio||1,1.5);w=canvas.clientWidth;h=canvas.clientHeight;canvas.width=w*d;canvas.height=h*d;c.setTransform(d,0,0,d,0,0);sw=signal.clientWidth;sh=signal.clientHeight;signal.width=sw*d;signal.height=sh*d;sc.setTransform(d,0,0,d,0,0);sceneDirty=true;}addEventListener('resize',resize);resize();const randomCache=new Map();function random(n){if(randomCache.has(n))return randomCache.get(n);let x=Math.sin(n*127.1+311.7)*43758.5453,v=x-Math.floor(x);if(randomCache.size<12000)randomCache.set(n,v);return v}function plant(n=60,initial=false,side=0){
const seed=Math.random()*1000,angle=Math.random()*Math.PI*2,r=Math.sqrt(Math.random())*.94;
sceneDirty=true;plants.push({x:side?side*(.83+Math.random()*.25):Math.cos(angle)*r,y:side?(Math.random()-.5)*1.4:Math.sin(angle)*r,large:random(seed+2)>.72,height:35+random(seed+3)*60,born:performance.now()-(initial?9000:0),seed,n});
if(plants.length>110)plants.shift();$('#plantcount').textContent=String(plants.length).padStart(2,'0')+' SPECIMENS'}
function plantEdges(initial=false){for(const side of [-1,1])for(let i=0;i<9;i++)plant(60+i,initial,side)}
for(let i=0;i<85;i++)plant(48+i,true);
plantEdges(true);
$('#reset').onclick=()=>{plants=[];for(let i=0;i<65;i++)plant(60+i);plantEdges()};
function drawPlant(p,time,offset=0,alpha=1){
let ease=fx(3),duration=ease?400+ease[1]*6500:900,t=Math.min(1,(time-p.born)/duration);
if(ease)t=t**(.3+ease[0]*3.7);
if(fx(10)){let steps=4+defs[10].p[0]*18;t=Math.floor(t*steps)/steps}
const scale=Math.min(w*.29,h*.36),pan=fx(11),lp=fx(5),hp=fx(6),dist=fx(4),chor=fx(1),fl=fx(9),vib=fx(8),trem=fx(7),rev=fx(0);
let x=w/2+p.x*scale+offset+(pan?(pan[0]-.5)*scale*.55:0),y=h*.53+p.y*scale;
let H=p.height*t*(p.large?1:.48)*Math.min(1,scale/210);
const coloured=defs.filter(f=>f.on);
let colour=coloured.length?coloured[Math.floor(p.seed)%coloured.length].color:'#ffffff';
let sway=(chor?Math.sin(time*.0006+p.seed)*chor[1]*7:0)+(vib?Math.sin(time*.001*(2+vib[0]*15)+p.seed)*vib[1]*3:0);
c.save();c.globalAlpha=alpha*(.55+random(p.seed+9)*.4);c.lineWidth=hp?.3+(1-hp[0])*.45:.65;c.strokeStyle='#a1acae';
function line(ax,ay,bx,by){c.beginPath();c.moveTo(ax,ay);if(dist)c.lineTo((ax+bx)/2+dist[0]*8,(ay+by)/2);if(fl)c.quadraticCurveTo(ax+Math.sin(time*.001+p.seed)*fl[1]*13,(ay+by)/2,bx,by);else c.lineTo(bx,by);c.stroke()}
function bud(bx,by,size){size*=t*(trem?1+Math.sin(time*.001*(1+trem[0]*14))*trem[1]*.4:1);if(size<.05)return;c.fillStyle=colour;c.shadowBlur=0;c.beginPath();c.ellipse(bx,by,size*.65,size, .15,0,Math.PI*2);c.fill();if(rev&&rev[2]>.01){let opacity=c.globalAlpha;c.globalAlpha*=rev[2]*.15;c.beginPath();c.arc(bx,by,size*2.7,0,Math.PI*2);c.fill();c.globalAlpha=opacity}if(rev){c.globalAlpha*=.5;c.fillRect(bx+random(bx)*16-8,by-9,1,1);c.globalAlpha*=2}}
line(x,y,x+sway,y-H);bud(x+sway,y-H,p.large?1.8:1.3);
if(p.large){const count=lp?Math.max(2,Math.round(lp[0]*7)):7;
for(let j=0;j<count;j++){let rr=random(p.seed+j),side=j%2?1:-1,start=.3+j/count*.48,bx=x+sway*start,by=y-H*start,len=(11+rr*20)*t*(hp?1-hp[0]*.7:1),ex=bx+side*len,ey=by-len*(.7+rr*.45);line(bx,by,ex,ey);bud(ex,ey,1.5+rr*.8);
for(let k=0;k<2;k++){let q=.48+k*.23,tx=bx+(ex-bx)*q,ty=by+(ey-by)*q,xx=tx+side*(4+random(p.seed+j+k+44)*8)*t,yy=ty-(8+rr*9)*t;line(tx,ty,xx,yy);bud(xx,yy,1.3+rr*.5)}
if(chor){c.globalAlpha*=.4;line(bx+3,by,ex+3+sway*.5,ey-2);bud(ex+3,ey-2,1.2);c.globalAlpha/=.4}}
}c.restore()}
let data=new Uint8Array(2048),lastAudioTime=0,lastAudioAdvance=0;let previousFrame=0,lastStatusUpdate=0,frameId=0;const audioLabel=$('#audiolevel');
function frame(time){frameId=0;if(document.hidden)return;if(time-previousFrame<1000/24){frameId=requestAnimationFrame(frame);return}previousFrame=time;
const animated=Boolean(fx(1)||fx(7)||fx(8)||fx(9));
const growing=plants.some(p=>time-p.born<(fx(3)?400+defs[3].p[1]*6500:900));
if(sceneDirty||animated||growing){sceneDirty=false;c.clearRect(0,0,w,h);for(let i=0;i<65;i++){c.fillStyle=`rgba(157,184,158,${.06+random(i)*.12})`;c.fillRect(random(i+70)*w,random(i+200)*h,1,1)}plants.forEach(p=>{if(fx(2)){drawPlant(p,time,18+defs[2].p[0]*45,.2);if(defs[2].p[1]>.4)drawPlant(p,time,-30,.12)}drawPlant(p,time)});}sc.clearRect(0,0,sw,sh);if(analyser)analyser.getByteTimeDomainData(data);let rms=0;if(analyser){for(let v of data)rms+=((v-128)/128)**2;rms=Math.sqrt(rms/data.length)}
if(ctx&&ctx.currentTime!==lastAudioTime){lastAudioTime=ctx.currentTime;lastAudioAdvance=time}if(time-lastStatusUpdate>250){lastStatusUpdate=time;const stalled=playing&&time-lastAudioAdvance>2000;let label=stalled?'Предпросмотр приостановил звук · открой localhost:8765 в браузере':ctx?.state==='running'?(rms>.002?'Звук идёт · '+Math.round(20*Math.log10(rms))+' dB':'Готов к игре'):'Нажми Play для звука';if(audioLabel.textContent!==label)audioLabel.textContent=label;}
sc.strokeStyle='#8fae9c';sc.lineWidth=1;sc.beginPath();for(let x=0;x<sw;x+=2){let v=analyser?(data[Math.floor(x/sw*data.length)]-128)/128:0;let yy=sh/2+v*sh*2.5;if(x===0)sc.moveTo(x,yy);else sc.lineTo(x,yy)}sc.stroke();if(playing||activeNotes.size||animated||growing||sceneDirty)frameId=requestAnimationFrame(frame)}
function wakeFrame(){if(!frameId&&!document.hidden)frameId=requestAnimationFrame(frame)}
addEventListener('resize',wakeFrame);document.addEventListener('visibilitychange',()=>{if(document.hidden){stopAudio();cancelAnimationFrame(frameId);frameId=0}else{sceneDirty=true;wakeFrame()}});
document.addEventListener('input',wakeFrame);document.addEventListener('click',wakeFrame);document.addEventListener('pointerdown',wakeFrame);document.addEventListener('keydown',wakeFrame);
update();wakeFrame();

$('#tempo-button').onclick=()=>{const panel=$('#tempo-panel');panel.hidden=!panel.hidden;$('#tempo-button').setAttribute('aria-expanded',!panel.hidden)};
