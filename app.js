import { pipeline, env, AutoModel, AutoProcessor, RawImage } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2";
const $ = id => document.getElementById(id);
const state={source:null,sourceUrl:null,fileName:"rebag-photo",width:0,height:0,mask:null,baseMask:null,subjectCanvas:null,background:"transparent",backgroundImage:null,backgroundUrl:null,mode:"erase",brushSize:32,edgeCleanup:28,decontaminate:100,cleanedSource:null,remover:null,ben2Remover:null,currentModel:"ormbg",mattingModel:null,mattingProcessor:null,modelLoading:false,modelPromise:null,busy:false,pointerDown:false,lastPoint:null};
const preview=$("previewCanvas"),brush=$("brushCanvas"),previewCtx=preview.getContext("2d",{willReadFrequently:true}),brushCtx=brush.getContext("2d"),toastEl=$("toast");
function toast(message){toastEl.textContent=message;toastEl.classList.add("show");clearTimeout(toast._timer);toast._timer=setTimeout(()=>toastEl.classList.remove("show"),3200)}
function setBusy(busy,label){state.busy=busy;$("removeButton").disabled=busy||!state.source;$("refineMatte").disabled=busy||!state.mask;$("removeButton").textContent=busy?(label||"Memproses…"):"✦ Hapus & ganti background"}
function setProgress(value,label){$("progressWrap").hidden=false;$("progressBar").style.width=Math.max(0,Math.min(100,value))+"%";$("progressText").textContent=label}
function updateDiagnostics(){
  const device=$("diagDevice"),memory=$("diagMemory");
  if(device)device.textContent=navigator.gpu?"GPU WebGPU tersedia · adapter dicek saat mulai":"CPU / WASM kompatibel";
  if(memory){
    const parts=[];
    if(navigator.deviceMemory)parts.push("RAM perangkat ~"+navigator.deviceMemory+" GB");
    if(performance.memory&&Number.isFinite(performance.memory.usedJSHeapSize))parts.push("JS heap "+Math.round(performance.memory.usedJSHeapSize/1048576)+" MB");
    if(navigator.hardwareConcurrency)parts.push(navigator.hardwareConcurrency+" thread logis");
    memory.textContent=parts.length?parts.join(" · "):"Browser tidak membuka data memori";
  }
}
function finishProgress(){$("progressWrap").hidden=true;$("progressBar").style.width="0%"}
function imageFromFile(file){return new Promise((resolve,reject)=>{const url=URL.createObjectURL(file),img=new Image();img.onload=()=>resolve({img,url});img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error("File foto tidak dapat dibuka."))};img.src=url})}
function createCanvas(width,height){const c=document.createElement("canvas");c.width=width;c.height=height;return c}
function buildSubjectCanvas(){if(!state.subjectCanvas||state.subjectCanvas.width!==state.width||state.subjectCanvas.height!==state.height)state.subjectCanvas=createCanvas(state.width,state.height);const c=state.subjectCanvas,ctx=c.getContext("2d");ctx.globalCompositeOperation="source-over";ctx.clearRect(0,0,state.width,state.height);ctx.drawImage(state.cleanedSource||state.source,0,0,state.width,state.height);if(state.mask){ctx.globalCompositeOperation="destination-in";ctx.drawImage(state.mask,0,0);ctx.globalCompositeOperation="source-over"}return c}
function drawBackground(ctx){if(state.background==="transparent")return;if(state.background instanceof HTMLImageElement){const bg=state.background,scale=Math.max(state.width/bg.naturalWidth,state.height/bg.naturalHeight),w=bg.naturalWidth*scale,h=bg.naturalHeight*scale;ctx.drawImage(bg,(state.width-w)/2,(state.height-h)/2,w,h)}else{ctx.fillStyle=state.background;ctx.fillRect(0,0,state.width,state.height)}}
function composeFinalCanvas({forJpg=false}={}){
  const canvas=createCanvas(state.width,state.height),ctx=canvas.getContext("2d");
  if(forJpg&&state.background==="transparent"){ctx.fillStyle="#fff";ctx.fillRect(0,0,state.width,state.height)}
  else drawBackground(ctx);
  ctx.drawImage(buildSubjectCanvas(),0,0);
  return canvas;
}
let renderQueued=false;
function render(){
  if(!state.source||renderQueued)return;
  renderQueued=true;
  requestAnimationFrame(()=>{
    renderQueued=false;
    previewCtx.clearRect(0,0,preview.width,preview.height);
    // Preview and downloads share the exact same compositing function.
    drawBackground(previewCtx);
    previewCtx.drawImage(buildSubjectCanvas(),0,0);
  });
}
function showEditor(){if(!state.source)return;$("removeButton").disabled=state.busy;$("emptyState").hidden=true;preview.width=brush.width=state.width;preview.height=brush.height=state.height;preview.classList.add("visible");brush.classList.add("visible");brush.style.pointerEvents=state.mask?"auto":"none";brushCtx.clearRect(0,0,brush.width,brush.height);render();$("dimensions").textContent=state.width.toLocaleString("id-ID")+" × "+state.height.toLocaleString("id-ID")+" px";$("previewStatus").textContent=state.mask?"Background terhapus":"Foto asli";$("zoomLabel").textContent="Rasio dan resolusi asli";$("resetMask").disabled=!state.mask;enableExports()}
function enableExports(){["exportPng","exportJpg","exportPdf"].forEach(id=>$(id).disabled=!state.source||state.busy);$("refineMatte").disabled=!state.mask||state.busy}
async function applyEdgeCleanup(){
  if(!state.baseMask||!state.mask)return;
  const source=state.baseMask.getContext("2d",{willReadFrequently:true}).getImageData(0,0,state.width,state.height);
  const pixels=source.data,width=state.width,height=state.height,stride=width*4;
  const alpha=new Uint8Array(width*height);
  for(let p=0,j=3;p<alpha.length;p++,j+=4)alpha[p]=pixels[j];
  const strength=state.edgeCleanup/100;
  const cutoff=0.018+strength*0.105,exponent=1+strength*.55;
  for(let y=0;y<height;y++){
    if((y&63)===63)await new Promise(resolve=>setTimeout(resolve,0));
    for(let x=0,i=y*stride;x<width;x++,i+=4){
      const a=alpha[y*width+x]/255;
      if(a<=.008){pixels[i+3]=0;continue}
      if(a>=.94||strength===0)continue;
      let v=Math.pow(Math.max(0,Math.min(1,(a-cutoff)/(1-cutoff))),exponent);
      if(a<.20){
        let near=0;
        for(let dy=-2;dy<=2;dy++){
          const yy=y+dy;if(yy<0||yy>=height)continue;
          for(let dx=-2;dx<=2;dx++){
            const xx=x+dx;if(xx<0||xx>=width)continue;
            const n=alpha[yy*width+xx]/255;if(n>near)near=n;
          }
        }
        if(a<.15&&near<.42)v*=Math.max(.08,near/.42);
        if(a<.035&&near<.18)v=0;
      }
      pixels[i+3]=Math.round(v*255);
    }
  }
  state.mask.getContext("2d").putImageData(source,0,0);
}
async function naturalizeHairMatte(){
  if(!state.mask)return;
  const ctx=state.mask.getContext("2d",{willReadFrequently:true});
  const image=ctx.getImageData(0,0,state.width,state.height),data=image.data;
  const w=state.width,h=state.height,alpha=new Uint8Array(w*h);
  for(let p=0,j=3;p<alpha.length;p++,j+=4)alpha[p]=data[j];
  // Small 3x3 edge-only smoothing; opaque face/clothing pixels and isolated fine strands remain untouched.
  for(let y=1;y<h-1;y++){
    if((y&63)===63)await new Promise(resolve=>setTimeout(resolve,0));
    for(let x=1;x<w-1;x++){
      const p=y*w+x,a=alpha[p]/255;
      if(a<.06||a>.88)continue;
      const n=(alpha[p-w]+alpha[p+w]+alpha[p-1]+alpha[p+1])/1020;
      const blend=Math.min(.12,Math.abs(a-n)*.16+.025);
      data[p*4+3]=Math.round((a*(1-blend)+n*blend)*255);
    }
  }
  ctx.putImageData(image,0,0);
}
async function sharpenHairEdgeMatte(){
  // The segmentation model already returns a soft matte. Avoid a second full-resolution
  // sharpening pass: it costs time and can erase translucent hair strands or create halos.
  return;
}
async function decontaminateEdgeColors(){
  if(!state.source||!state.mask)return;
  const w=state.width,h=state.height,strength=state.decontaminate/100;
  if(strength<=0){state.cleanedSource=null;return}
  const canvas=createCanvas(w,h),ctx=canvas.getContext("2d",{willReadFrequently:true});
  ctx.drawImage(state.source,0,0,w,h);
  const image=ctx.getImageData(0,0,w,h),src=image.data;
  const alpha=state.mask.getContext("2d",{willReadFrequently:true}).getImageData(0,0,w,h).data;
  const dirs=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];
  const maxRadius=8,rs=[],gs=[],bs=[];
  const median=a=>{a.sort((x,y)=>x-y);return a[a.length>>1]};
  for(let y=0;y<h;y++){
    if((y&31)===31)await new Promise(resolve=>setTimeout(resolve,0));
    for(let x=0,i=y*w*4;x<w;x++,i+=4){
      const a=alpha[i+3]/255;
      if(a<.025||a>.98)continue;
      rs.length=gs.length=bs.length=0;
      for(const [dx,dy] of dirs){
        for(let r=1;r<=maxRadius;r++){
          const xx=x+dx*r,yy=y+dy*r;
          if(xx<0||xx>=w||yy<0||yy>=h)break;
          const q=(yy*w+xx)*4;
          if(alpha[q+3]<12){rs.push(src[q]);gs.push(src[q+1]);bs.push(src[q+2]);break}
        }
      }
      if(rs.length<3)continue;
      const br=median(rs),bg=median(gs),bb=median(bs),inv=1/Math.max(.16,a);
      const fr=Math.max(0,Math.min(255,(src[i]-(1-a)*br)*inv));
      const fg=Math.max(0,Math.min(255,(src[i+1]-(1-a)*bg)*inv));
      const fb=Math.max(0,Math.min(255,(src[i+2]-(1-a)*bb)*inv));
      const confidence=Math.min(1,rs.length/5),mix=Math.min(.94,strength*confidence*Math.min(1,a/.10));
      src[i]=Math.round(src[i]*(1-mix)+fr*mix);
      src[i+1]=Math.round(src[i+1]*(1-mix)+fg*mix);
      src[i+2]=Math.round(src[i+2]*(1-mix)+fb*mix);
    }
  }
  ctx.putImageData(image,0,0);
  state.cleanedSource=canvas;
}
async function refineHairMatting({automatic=false}={}){
  if(!state.source||!state.mask||state.busy)return;
  setBusy(true,"Menyempurnakan rambut & tepian…");
  let imageUrl=null;
  try{
    setProgress(12,"Memuat model portrait matting…");
    if(!state.mattingModel||!state.mattingProcessor){
      [state.mattingModel,state.mattingProcessor]=await Promise.all([
        AutoModel.from_pretrained("Xenova/modnet",{dtype:"fp32"}),
        AutoProcessor.from_pretrained("Xenova/modnet")
      ]);
    }
    setProgress(42,"Menganalisis helaian rambut dan tepi subjek…");
    const scale=Math.min(1,1024/Math.max(state.width,state.height));
    const w=Math.max(1,Math.round(state.width*scale)),h=Math.max(1,Math.round(state.height*scale));
    const input=createCanvas(w,h);
    input.getContext("2d").drawImage(state.source,0,0,w,h);
    const blob=await new Promise((resolve,reject)=>input.toBlob(v=>v?resolve(v):reject(new Error("Gagal menyiapkan foto untuk matting.")),"image/png"));
    imageUrl=URL.createObjectURL(blob);
    const image=await RawImage.fromURL(imageUrl);
    const {pixel_values}=await state.mattingProcessor(image);
    const {output}=await state.mattingModel({input:pixel_values});
    if(!output||!output[0])throw new Error("Model tidak menghasilkan alpha matte.");
    const matte=await RawImage.fromTensor(output[0].mul(255).to("uint8")).resize(image.width,image.height);
    if(!matte.data||!matte.width||!matte.height||!matte.channels)throw new Error("Alpha matte tidak valid.");
    setProgress(78,"Menggabungkan matte rambut dengan deteksi subjek…");
    const refined=createCanvas(state.width,state.height),ctx=refined.getContext("2d");
    const pixels=ctx.createImageData(state.width,state.height),base=state.mask.getContext("2d",{willReadFrequently:true}).getImageData(0,0,state.width,state.height).data,out=pixels.data;
    // Fuse both masks: keep confident ORMBG foreground/background decisions,
    // and let MODNet refine only the uncertain silhouette and fine hair.
    const channels=matte.channels;
    for(let y=0;y<state.height;y++){
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const my=Math.min(matte.height-1,Math.floor(y*matte.height/state.height));
      for(let x=0,i=(y*state.width)*4;x<state.width;x++,i+=4){
        const mx=Math.min(matte.width-1,Math.floor(x*matte.width/state.width));
        const mi=(my*matte.width+mx)*channels;
        let value=matte.data[mi];
        if(channels>=3)value=(matte.data[mi]+matte.data[mi+1]+matte.data[mi+2])/3;
        const modnetAlpha=Math.max(0,Math.min(255,value));
        const baseAlpha=base[i+3];
        let fusedAlpha;
        if(baseAlpha>=238){
          // ORMBG is already confident: preserve eyes, skin, clothing and details.
          fusedAlpha=baseAlpha;
        }else if(baseAlpha>=190){
          // On likely subject pixels, use MODNet only as a gentle correction.
          fusedAlpha=Math.round(baseAlpha*.88+modnetAlpha*.12);
        }else if(baseAlpha<=6){
          // Recover only reasonably confident fine hair from the second model.
          fusedAlpha=modnetAlpha>=45?Math.round(modnetAlpha*.68):0;
        }else{
          // Blend models mainly around uncertain silhouette pixels.
          fusedAlpha=Math.round(baseAlpha*.55+modnetAlpha*.45);
        }
        out[i]=out[i+1]=out[i+2]=255;
        out[i+3]=Math.max(0,Math.min(255,fusedAlpha));
      }
    }
    ctx.putImageData(pixels,0,0);
    state.baseMask=refined;state.mask=createCanvas(state.width,state.height);
    state.mask.getContext("2d").drawImage(refined,0,0);
    await applyEdgeCleanup();await naturalizeHairMatte();await sharpenHairEdgeMatte();await decontaminateEdgeColors();render();
    $("previewStatus").textContent="Matte rambut dan tepi diperhalus";
    toast(automatic?"Penghapusan background dan perapian matte otomatis selesai.":"Perapian matte selesai. Periksa detail sebelum ekspor.");
  }catch(error){
    console.error(error);
    $("previewStatus").textContent="Background terhapus · matting tambahan dilewati";
    toast(automatic?"Background utama tetap tersedia. Perapian matte otomatis dilewati.":"Matting rambut tidak berhasil: "+(error.message||"coba lagi."));
  }finally{
    if(imageUrl)URL.revokeObjectURL(imageUrl);
    finishProgress();setBusy(false);enableExports();
  }
}
async function loadModel(){
  if(state.remover)return state.remover;
  if(state.modelPromise)return state.modelPromise;
  state.modelPromise=(async()=>{
    state.modelLoading=true;
    try{
      setProgress(8,"Menyiapkan mesin AI…");
      env.allowLocalModels=false;env.useBrowserCache=true;
      let remover=null;
      if(navigator.gpu&&typeof navigator.gpu.requestAdapter==="function"){
        try{
          setProgress(18,"Memeriksa dukungan GPU…");
          const adapter=await navigator.gpu.requestAdapter();
          if(adapter&&adapter.features&&adapter.features.has("shader-f16")){
            setProgress(28,"Menyiapkan AI dengan GPU FP16…");
            remover=await pipeline("background-removal","Orangebot/ormbg-ONNX",{device:"webgpu",dtype:"fp16"});
          }else console.info("WebGPU adapter/FP16 tidak tersedia; menggunakan CPU/WASM.");
        }catch(error){console.warn("WebGPU tidak dapat digunakan; beralih ke CPU/WASM.",error)}
      }else console.info("WebGPU tidak didukung browser; menggunakan CPU/WASM.");
      if(!remover){
        setProgress(32,"Menyiapkan AI mode kompatibel (CPU/WASM)…");
        remover=await pipeline("background-removal","Orangebot/ormbg-ONNX",{device:"wasm",dtype:"uint8"});
      }
      state.remover=remover;$("diagModel").textContent="Siap · model tersimpan di sesi";updateDiagnostics();return remover;
    }finally{state.modelLoading=false}
  })();
  try{return await state.modelPromise}finally{state.modelPromise=null}
}
async function loadBen2Model(){
  if(state.ben2Remover)return state.ben2Remover;
  if(state.modelLoading)throw new Error("Model AI sedang disiapkan. Tunggu sebentar.");
  state.modelLoading=true;
  try{
    setProgress(10,"Menyiapkan model BEN2…");
    env.allowLocalModels=false;
    env.useBrowserCache=true;
    let remover=null;
    if(navigator.gpu&&typeof navigator.gpu.requestAdapter==="function"){
      try{
        const adapter=await navigator.gpu.requestAdapter();
        if(adapter&&adapter.features&&adapter.features.has("shader-f16")){
          setProgress(24,"Memuat BEN2 untuk GPU…");
          remover=await pipeline("background-removal","onnx-community/BEN2-ONNX",{device:"webgpu",dtype:"fp16"});
        }
      }catch(error){console.warn("BEN2 WebGPU gagal; mencoba WASM.",error)}
    }
    if(!remover){
      setProgress(28,"Memuat BEN2 mode kompatibel (WASM FP16)…");
      remover=await pipeline("background-removal","onnx-community/BEN2-ONNX",{device:"wasm",dtype:"fp16"});
    }
    state.ben2Remover=remover;
    return remover;
  }finally{state.modelLoading=false}
}
async function removeBackground({autoRefine=false,model="ormbg"}={}){
  const startedAt=performance.now();
  if(!state.source||state.busy)return;
  setBusy(true,model==="ben2"?"Menyiapkan BEN2…":"Menyiapkan AI…");
  try{
    const remover=model==="ben2"?await loadBen2Model():await loadModel();
    setProgress(55,model==="ben2"?"BEN2 menganalisis rambut dan tepian…":"AI sedang mengenali objek…");
    const maxSide=1280,scale=Math.min(1,maxSide/Math.max(state.width,state.height));
    const inferenceWidth=Math.max(1,Math.round(state.width*scale)),inferenceHeight=Math.max(1,Math.round(state.height*scale));
    const inferenceCanvas=createCanvas(inferenceWidth,inferenceHeight);
    inferenceCanvas.getContext("2d").drawImage(state.source,0,0,inferenceWidth,inferenceHeight);
    const inferenceBlob=await new Promise((resolve,reject)=>inferenceCanvas.toBlob(blob=>blob?resolve(blob):reject(new Error("Gagal menyiapkan gambar untuk AI.")),"image/png"));
    const result=model==="ben2"?await remover([inferenceBlob]):await remover(inferenceBlob);
    const cutout=Array.isArray(result)?result[0]:result;
    if(!cutout)throw new Error("AI tidak menghasilkan mask. Coba foto lain.");
    let cutoutCanvas;
    if(typeof cutout.toCanvas==="function")cutoutCanvas=cutout.toCanvas();
    else if(cutout instanceof HTMLCanvasElement)cutoutCanvas=cutout;
    else throw new Error("Format hasil AI tidak dikenali.");
    const cutoutCtx=cutoutCanvas.getContext("2d",{willReadFrequently:true});
    const pixels=cutoutCtx.getImageData(0,0,cutoutCanvas.width,cutoutCanvas.height),data=pixels.data;
    let hasAlpha=false;
    for(let i=3;i<data.length;i+=4){if(data[i]<250){hasAlpha=true;break}}
    if(!hasAlpha){
      for(let i=0;i<data.length;i+=4)data[i+3]=Math.round(data[i]*.299+data[i+1]*.587+data[i+2]*.114);
      cutoutCtx.putImageData(pixels,0,0);
    }
    setProgress(88,"Menyusun matte pada resolusi asli…");
    const mask=createCanvas(state.width,state.height);
    const maskCtx=mask.getContext("2d");maskCtx.imageSmoothingEnabled=true;maskCtx.imageSmoothingQuality="high";
    maskCtx.drawImage(cutoutCanvas,0,0,state.width,state.height);
    state.currentModel=model;
    state.cleanedSource=null;
    state.mask=mask;
    state.baseMask=createCanvas(state.width,state.height);
    state.baseMask.getContext("2d").drawImage(mask,0,0);
    await applyEdgeCleanup();
    await naturalizeHairMatte();
    await sharpenHairEdgeMatte();
    await decontaminateEdgeColors();
    brush.style.pointerEvents="auto";
    render();
    $("previewStatus").textContent=model==="ben2"?"BEN2 · matte rambut detail":"ORMBG · background terhapus";
    $("resetMask").disabled=false;
    finishProgress();
    const elapsed=((performance.now()-startedAt)/1000).toFixed(1);$("diagDuration").textContent=elapsed+" detik";
    toast(model==="ben2"?"BEN2 selesai. Periksa rambut dan tepian; model alternatif ini masih tahap uji.":`Background berhasil dihapus dalam ${elapsed} detik. Periksa tepi objek sebelum ekspor.`);
  }catch(error){
    console.error(error);
    finishProgress();
    const detail=error&&error.message?error.message:String(error);
    toast((model==="ben2"?"BEN2 gagal: ":"")+detail+" — coba muat ulang halaman dan periksa koneksi model.");
  }finally{
    setBusy(false);
    enableExports();
    if(autoRefine&&state.mask)await refineHairMatting({automatic:true});
  }
}function setBackground(value){
  state.background=value;
  document.querySelectorAll(".swatch").forEach(b=>{
    const selected=typeof value==="string"&&b.dataset.bg===value;
    b.classList.toggle("selected",selected);
    b.setAttribute("aria-pressed",String(selected));
  });
  render();
}
let pickerHue=210,pickerSaturation=100,pickerValue=100;
function hsvToRgb(h,s,v){s/=100;v/=100;const c=v*s,x=c*(1-Math.abs((h/60)%2-1)),m=v-c;let r=0,g=0,b=0;if(h<60){r=c;g=x}else if(h<120){r=x;g=c}else if(h<180){g=c;b=x}else if(h<240){g=x;b=c}else if(h<300){r=x;b=c}else{r=c;b=x}return [r,g,b].map(n=>Math.round((n+m)*255))}
function hsvToHex(h,s,v){return "#"+hsvToRgb(h,s,v).map(n=>n.toString(16).padStart(2,"0")).join("")}
function rgbToHsv(r,g,b){r/=255;g/=255;b/=255;const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;let h=0;if(d){if(max===r)h=60*(((g-b)/d)%6);else if(max===g)h=60*((b-r)/d+2);else h=60*((r-g)/d+4)}if(h<0)h+=360;return [Math.round(h),Math.round(max?d/max*100:0),Math.round(max*100)]}
function syncPickerFields(color){const [r,g,b]=hsvToRgb(pickerHue,pickerSaturation,pickerValue);[["pickerH",pickerHue],["pickerS",pickerSaturation],["pickerV",pickerValue],["pickerR",r],["pickerG",g],["pickerB",b]].forEach(([id,v])=>$(id).value=v);$("pickerHex").value=color}
function applyLivePicker(){const color=hsvToHex(pickerHue,pickerSaturation,pickerValue);$("saturationPicker").style.backgroundColor="hsl("+pickerHue+",100%,50%)";$("colorPickerHandle").style.left=pickerSaturation+"%";$("colorPickerHandle").style.top=(100-pickerValue)+"%";$("customColorPreview").style.background=color;syncPickerFields(color);setBackground(color)}
function updatePickerFromPointer(event,element,kind){
  const rect=element.getBoundingClientRect();
  if(!rect.width||!rect.height)return;
  const x=Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width));
  const y=Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height));
  if(kind==="hue")pickerHue=Math.min(359,Math.round(x*359));
  else{pickerSaturation=Math.round(x*100);pickerValue=Math.round((1-y)*100)}
  applyLivePicker();
}
function bindLivePicker(element,kind){
  let dragging=false;
  element.addEventListener("pointerdown",e=>{
    if(e.button!==undefined&&e.button!==0)return;
    dragging=true;
    if(element.setPointerCapture)element.setPointerCapture(e.pointerId);
    updatePickerFromPointer(e,element,kind);
    e.preventDefault();
  });
  element.addEventListener("pointermove",e=>{if(dragging)updatePickerFromPointer(e,element,kind)});
  const stop=e=>{
    dragging=false;
    try{if(element.hasPointerCapture?.(e.pointerId))element.releasePointerCapture(e.pointerId)}catch(_){}
  };
  element.addEventListener("pointerup",stop);
  element.addEventListener("pointercancel",stop);
  element.addEventListener("lostpointercapture",()=>{dragging=false});
  element.addEventListener("keydown",e=>{
    const step=e.shiftKey?10:1;
    if(kind==="hue"){
      if(e.key==="ArrowRight"||e.key==="ArrowUp")pickerHue=(pickerHue+step)%360;
      else if(e.key==="ArrowLeft"||e.key==="ArrowDown")pickerHue=(pickerHue-step+360)%360;
      else return;
    }else{
      if(e.key==="ArrowRight")pickerSaturation=Math.min(100,pickerSaturation+step);
      else if(e.key==="ArrowLeft")pickerSaturation=Math.max(0,pickerSaturation-step);
      else if(e.key==="ArrowUp")pickerValue=Math.min(100,pickerValue+step);
      else if(e.key==="ArrowDown")pickerValue=Math.max(0,pickerValue-step);
      else return;
    }
    e.preventDefault();applyLivePicker();
  });
}
function setPickerFromHex(value){const clean=value.trim().replace(/^#/,"");if(!/^[0-9a-fA-F]{6}$/.test(clean))return;const rgb=clean.match(/../g).map(v=>parseInt(v,16));[pickerHue,pickerSaturation,pickerValue]=rgbToHsv(...rgb);applyLivePicker()}
function bindPickerFields(){["pickerH","pickerS","pickerV"].forEach((id,index)=>$(id).addEventListener("change",e=>{const v=Number(e.target.value);if(!Number.isFinite(v))return;const vals=[pickerHue,pickerSaturation,pickerValue];vals[index]=Math.max(0,Math.min([359,100,100][index],v));[pickerHue,pickerSaturation,pickerValue]=vals;applyLivePicker()}));["pickerR","pickerG","pickerB"].forEach((id,index)=>$(id).addEventListener("change",e=>{const rgb=hsvToRgb(pickerHue,pickerSaturation,pickerValue);rgb[index]=Math.max(0,Math.min(255,Number(e.target.value)||0));[pickerHue,pickerSaturation,pickerValue]=rgbToHsv(...rgb);applyLivePicker()}));$("pickerHex").addEventListener("change",e=>setPickerFromHex(e.target.value));$("pickerHex").addEventListener("keydown",e=>{if(e.key==="Enter"){setPickerFromHex(e.target.value);e.target.blur()}})}


function downloadBlob(blob,name){if(!(blob instanceof Blob)||blob.size===0)throw new Error("File PNG kosong atau gagal dibuat.");const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;a.style.display="none";a.rel="noopener";document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}
function canvasBlob(canvas,type,quality){return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error("Gagal membuat file ekspor.")),type,quality))}
function makeExportCanvas(forJpg){return composeFinalCanvas({forJpg})}
async function exportPng(){if(!state.source||state.busy)return;try{downloadBlob(await canvasBlob(makeExportCanvas(false),"image/png"),state.fileName+"-rebag.png");toast("PNG berhasil dibuat pada resolusi asli.")}catch(e){toast(e.message)}}
async function exportJpg(){if(!state.source||state.busy)return;try{downloadBlob(await canvasBlob(makeExportCanvas(true),"image/jpeg",.95),state.fileName+"-rebag.jpg");toast("JPG kualitas 95% berhasil dibuat.")}catch(e){toast(e.message)}}
async function exportPdf(){if(!state.source||state.busy)return;const button=$("exportPdf");button.disabled=true;button.textContent="Menyiapkan…";try{const {jsPDF}=await import("https://cdn.jsdelivr.net/npm/jspdf@2.5.2/+esm"),canvas=makeExportCanvas(false),data=canvas.toDataURL("image/png"),dpi=300,pageWidth=state.width*72/dpi,pageHeight=state.height*72/dpi,orientation=pageWidth>pageHeight?"landscape":"portrait";const pdf=new jsPDF({orientation,unit:"pt",format:[pageWidth,pageHeight],compress:true});pdf.addImage(data,"PNG",0,0,pageWidth,pageHeight,undefined,"FAST");pdf.save(state.fileName+"-rebag.pdf");toast("PDF satu foto satu halaman berhasil dibuat.")}catch(e){console.error(e);toast("PDF gagal dibuat: "+(e.message||"coba lagi."))}finally{button.textContent="Unduh";enableExports()}}
async function runHairMatting(){if(!state.mask||state.busy)return;await refineHairMatting({automatic:false});enableExports()}
async function resetMask(){if(!state.baseMask)return;state.mask=createCanvas(state.width,state.height);state.mask.getContext("2d").drawImage(state.baseMask,0,0);await applyEdgeCleanup();await naturalizeHairMatte();await sharpenHairEdgeMatte();await decontaminateEdgeColors();render();toast("Mask AI dipulihkan dengan koreksi tepi saat ini.")}
function getCanvasPoint(event){const r=brush.getBoundingClientRect();return{x:(event.clientX-r.left)*state.width/r.width,y:(event.clientY-r.top)*state.height/r.height}}
function paintStroke(point){if(!state.mask||!state.baseMask)return;const ctx=state.mask.getContext("2d"),scale=state.width/brush.getBoundingClientRect().width,radius=state.brushSize*scale/2;ctx.save();ctx.lineCap="round";ctx.lineJoin="round";ctx.lineWidth=radius*2;if(state.mode==="erase"){ctx.globalCompositeOperation="destination-out";ctx.strokeStyle="rgba(0,0,0,1)";ctx.beginPath();if(state.lastPoint){ctx.moveTo(state.lastPoint.x,state.lastPoint.y);ctx.lineTo(point.x,point.y)}else{ctx.moveTo(point.x,point.y);ctx.lineTo(point.x+.01,point.y)}ctx.stroke()}else{const path=new Path2D();const from=state.lastPoint||point,dx=point.x-from.x,dy=point.y-from.y,dist=Math.hypot(dx,dy),steps=Math.max(1,Math.ceil(dist/Math.max(1,radius*.45)));for(let i=0;i<=steps;i++){const x=from.x+dx*i/steps,y=from.y+dy*i/steps;path.moveTo(x+radius,y);path.arc(x,y,radius,0,Math.PI*2)}ctx.beginPath();ctx.clip(path);ctx.globalCompositeOperation="source-over";ctx.drawImage(state.baseMask,0,0)}ctx.restore()}
function onBrushDown(e){if(!state.mask)return;state.pointerDown=true;brush.setPointerCapture(e.pointerId);state.lastPoint=null;const p=getCanvasPoint(e);paintStroke(p);state.lastPoint=p;render()}
function onBrushMove(e){if(!state.pointerDown)return;const p=getCanvasPoint(e);paintStroke(p);state.lastPoint=p;render()}
async function onBrushUp(){state.pointerDown=false;state.lastPoint=null;if(state.mask){await decontaminateEdgeColors();render()}}
async function loadMainPhoto(file){if(!file||!/^image\/(jpeg|png|webp)$/.test(file.type)){toast("Pilih foto JPG, PNG, atau WebP.");return}try{const loaded=await imageFromFile(file);if(state.sourceUrl)URL.revokeObjectURL(state.sourceUrl);state.source=loaded.img;state.sourceUrl=loaded.url;state.width=loaded.img.naturalWidth;state.height=loaded.img.naturalHeight;state.fileName=(file.name||"rebag-photo").replace(/\.[^.]+$/,"").replace(/[^\w-]+/g,"-");state.mask=null;state.baseMask=null;state.cleanedSource=null;$("fileMeta").textContent=file.name+" • "+state.width.toLocaleString("id-ID")+" × "+state.height.toLocaleString("id-ID")+" px";$("previewStatus").textContent="Foto siap diedit";showEditor();$("removeButton").disabled=false;$("previewStatus").textContent="Foto siap · AI sedang disiapkan";loadModel().then(()=>{if(state.source===loaded.img)$("previewStatus").textContent="Foto siap · AI siap digunakan"}).catch(error=>{console.warn("Persiapan AI awal gagal:",error);$("diagModel").textContent="Belum siap · akan dicoba saat mulai";if(state.source===loaded.img)$("previewStatus").textContent="Foto siap · AI dimuat saat mulai"});toast("Foto siap. Mesin AI mulai disiapkan di latar belakang.")}catch(e){toast(e.message)}}
$("photoInput").addEventListener("change",e=>loadMainPhoto(e.target.files[0]));
$("dropzone").addEventListener("dragover",e=>{e.preventDefault();$("dropzone").classList.add("dragover")});
$("dropzone").addEventListener("dragleave",()=>$("dropzone").classList.remove("dragover"));
$("dropzone").addEventListener("drop",e=>{e.preventDefault();$("dropzone").classList.remove("dragover");loadMainPhoto(e.dataTransfer.files[0])});
$("removeButton").addEventListener("click",()=>removeBackground({model:"ormbg",autoRefine:false}));
$("refineMatte").addEventListener("click",runHairMatting);
document.querySelectorAll(".swatch").forEach(b=>{b.addEventListener("click",()=>setBackground(b.dataset.bg))});
bindLivePicker($("saturationPicker"),"saturation");bindLivePicker($("huePicker"),"hue");bindPickerFields();applyLivePicker();updateDiagnostics();

$("backgroundInput").addEventListener("change",async e=>{
  const file=e.target.files&&e.target.files[0];if(!file)return;
  try{
    if(!["image/jpeg","image/png","image/webp"].includes(file.type))throw new Error("Pilih gambar JPG, PNG, atau WebP.");
    if(file.size>30*1024*1024)throw new Error("Ukuran gambar background maksimal 30 MB.");
    const loaded=await imageFromFile(file);
    if(state.backgroundUrl)URL.revokeObjectURL(state.backgroundUrl);
    state.backgroundUrl=loaded.url;
    state.backgroundImage=loaded.img;
    setBackground(loaded.img);
    $("backgroundImageMeta").textContent="Background: "+file.name+" · "+loaded.img.naturalWidth.toLocaleString("id-ID")+" × "+loaded.img.naturalHeight.toLocaleString("id-ID")+" px";
    toast("Background gambar berhasil diterapkan.");
  }catch(err){toast(err.message)}
  finally{e.target.value=""}
});
$("eraseMode").addEventListener("click",()=>{state.mode="erase";$("eraseMode").classList.add("active");$("restoreMode").classList.remove("active")});
$("restoreMode").addEventListener("click",()=>{state.mode="restore";$("restoreMode").classList.add("active");$("eraseMode").classList.remove("active")});
$("brushSize").addEventListener("input",e=>{state.brushSize=Number(e.target.value);$("brushValue").textContent=state.brushSize+" px"});let edgeTuneTimer=null;function scheduleEdgeTune(){clearTimeout(edgeTuneTimer);edgeTuneTimer=setTimeout(async()=>{if(!state.baseMask)return;state.mask=createCanvas(state.width,state.height);state.mask.getContext("2d").drawImage(state.baseMask,0,0);await applyEdgeCleanup();await naturalizeHairMatte();await sharpenHairEdgeMatte();await decontaminateEdgeColors();render()},180)}$("edgeCleanup").addEventListener("input",e=>{state.edgeCleanup=Number(e.target.value);$("edgeCleanupValue").textContent=state.edgeCleanup+"%";scheduleEdgeTune()});$("decontaminate").addEventListener("input",e=>{state.decontaminate=Number(e.target.value);$("decontaminateValue").textContent=state.decontaminate+"%";scheduleEdgeTune()});
$("resetMask").addEventListener("click",resetMask);
brush.addEventListener("pointerdown",onBrushDown);brush.addEventListener("pointermove",onBrushMove);brush.addEventListener("pointerup",onBrushUp);brush.addEventListener("pointercancel",onBrushUp);
$("exportPng").addEventListener("click",exportPng);$("exportJpg").addEventListener("click",exportJpg);$("exportPdf").addEventListener("click",exportPdf);
$("fitButton").addEventListener("click",()=>{if(state.source){showEditor();toast("Pratinjau disesuaikan ke area.")}});
$("resetView").addEventListener("click",()=>{if(state.source)render()});
// Biarkan browser menampilkan prompt instalasi PWA secara native.
if("serviceWorker"in navigator)window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(e=>console.warn("Service worker gagal didaftarkan:",e)));
enableExports();