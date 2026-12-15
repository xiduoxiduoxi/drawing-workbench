/* 预览和 PNG 导出共用绘制逻辑。编辑手柄是独立 DOM，不进入成片。 */
const layoutCanvas = (() => {
  const {pixels,clamp}=mossLayout;
  const srcOf=im=>cmImageSources(im)[0] || '';
  const images=new Map();
  function load(src) {
    if (!images.has(src)) {
      if(images.size>32) images.delete(images.keys().next().value);
      images.set(src,new Promise((resolve,reject)=>{
        const im=new Image();
        im.crossOrigin='anonymous';
        im.onload=()=>resolve(im);
        im.onerror=()=>{images.delete(src);reject(Error('无法读取图片'));};
        im.src=src;
      }));
    }
    return images.get(src);
  }
  function polygon(ctx,points) {
    points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));
    ctx.closePath();
  }
  function frame(ctx,c,size,img,i) {
    const [x,y,r,b]=pixels(c.box,size), w=r-x,h=b-y;
    if (w<=0 || h<=0) return;
    ctx.save();
    ctx.beginPath();
    if(c.shape==='circle') ctx.ellipse(x+w/2,y+h/2,w/2,h/2,0,0,2*Math.PI);
    else if(c.shape==='slant') polygon(ctx,[[x+w*.1,y],[r,y],[r-w*.1,b],[x,b]]);
    else ctx.rect(x,y,w,h);
    ctx.save();
    ctx.clip();
    ctx.fillStyle='#e9ebf2';
    ctx.fillRect(x,y,w,h);
    if(img) {
      const scale=(c.fit==='contain'?Math.min:Math.max)(w/img.width,h/img.height);
      const iw=img.width*scale, ih=img.height*scale;
      ctx.drawImage(img,x+(w-iw)*c.panX/100,y+(h-ih)*c.panY/100,iw,ih);
    } else {
      ctx.fillStyle='#abb1c4';
      ctx.font=`bold ${Math.min(92,h*.26,w*.26)}px system-ui`;
      ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillText(String(i+1).padStart(2,'0'),x+w/2,y+h/2);
    }
    ctx.restore();
    if(c.shape!=='bleed') {
      ctx.lineWidth=Math.max(2,size.w/360);ctx.strokeStyle='#171821';ctx.stroke();
    }
    ctx.restore();
  }
  function textLines(ctx,b,w,h) {
    for(let font=clamp(+b.font,6,240);font>=6;font--) {
      const bold=['shout','sfx'].includes(b.kind);
      ctx.font=`${bold?900:500} ${font}px "Microsoft YaHei", sans-serif`;
      const lines=[];
      for(const part of b.text.split('\n')) {
        let line='',len=0;
        for(const ch of part) {
          const advance=b.vertical?font*1.06:ctx.measureText(ch).width;
          if(advance>(b.vertical?h:w)) return null;
          if(len+advance>(b.vertical?h:w)) { lines.push(line); line='';len=0; }
          line+=ch; len+=advance;
        }
        lines.push(line);
      }
      const step=font*1.25;
      if(lines.length*step<=(b.vertical?w:h)) return {lines,step,font};
    }
    return null;
  }
  function letter(ctx,b,size,strict) {
    const [x,y,r,t]=pixels(b.box,size),w=r-x,h=t-y;
    if(w<=0||h<=0) return;
    ctx.save(); ctx.translate(x+w/2,y+h/2);
    ctx.fillStyle='white';ctx.strokeStyle='#14141b';ctx.lineWidth=Math.max(1.5,size.w/430);
    const plain=['free','sfx'].includes(b.kind), label=b.kind==='narration';
    const tail=!plain&&!label&&b.tail!=='none';
    const bh=tail?h*.83:h, cy=(bh-h)/2, side=b.tail==='left'?-1:1;
    if(!plain) {
      ctx.beginPath();
      if(label) ctx.rect(-w/2,-h/2,w,h);
      else if(['shout','thought'].includes(b.kind)) {
        const shout=b.kind==='shout';
        polygon(ctx,Array.from({length:shout?36:144},(_,i)=>{
          const a=i*Math.PI/(shout?18:72);
          const k=shout ? (i%2 ? .76 : 1) : .93+.07*Math.cos(12*a);
          return [Math.cos(a)*w*k/2,cy+Math.sin(a)*bh*k/2];
        }));
      } else ctx.ellipse(0,cy,w/2,bh/2,0,0,Math.PI*2);
      if(b.kind==='quiet') ctx.setLineDash([6,5]);
      ctx.fill();ctx.stroke();
      if(tail) {
        ctx.beginPath();
        if(b.kind==='thought') {
          for(const f of [.25,.37]) {
            const ty=(f===.25 ? .32 : .44)*h;
            ctx.moveTo(side*f*w,ty);
            ctx.arc(side*f*w,ty,Math.min(w,h)*(f===.25 ? .045 : .024),0,Math.PI*2);
          }
        } else {
          ctx.moveTo(side*w*.11,cy+bh*.39);ctx.lineTo(side*w*.35,h*.49);ctx.lineTo(side*w*.26,cy+bh*.33);
        }
        ctx.fill();ctx.stroke();
      }
    }
    const pad=plain ? .98 : label ? .88 : b.kind==='shout' ? .53 : .67;
    const fit=textLines(ctx,b,w*pad,bh*pad);
    if(!fit && strict) throw Error('文字超出气泡');
    if(fit) {
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#12121a';
      ctx.strokeStyle='#fff';ctx.lineWidth=fit.font*.13;ctx.lineJoin='round';
      const put=(s,a,d)=>{ if(plain)ctx.strokeText(s,a,d);ctx.fillText(s,a,d); };
      fit.lines.forEach((line,i)=>{
        const shift=(i-(fit.lines.length-1)/2)*fit.step;
        if(b.vertical) [...line].forEach((ch,j)=>put(ch,-shift,cy+(j-([...line].length-1)/2)*fit.font*1.06));
        else put(line,0,cy+shift);
      });
    }
    ctx.restore();
  }
  function source(page,mode,base) {
    if(mode==='result') return [cmImageSources(page.result)];
    if(mode==='single') return [base ? [base] : []];
    return page.layers.filter(l=>l.type==='cell').map(c=>cmImageSources(cmPanelImg(cmFind(c.ref))));
  }
  async function paint(canvas,page,size,mode,base,alpha,{strict=false,contain=false}={}) {
    const token=canvas._paint=(canvas._paint||0)+1;
    const srcs=source(page,mode,base);
    if(strict) {
      mossLayout.checkSize(size);
      if(!srcs.length||srcs.some(s=>!s.length)) throw Error('缺少成图');
      if(mode==='panels'||!page.result?.modelText) mossLayout.lettering(page.layers);
    }
    const imgs=await Promise.all(srcs.map(async candidates=>{
      for(const src of candidates) {
        try { return await load(src); }
        catch(e) { if(strict && src===candidates.at(-1)) throw e; }
      }
      return null;
    }));
    if(token!==canvas._paint) return;
    const {w,h}=size;
    const scale=strict?1:Math.min(1,2000/Math.max(w,h));
    canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
    const ctx=canvas.getContext('2d');
    ctx.scale(scale,scale);ctx.fillStyle='white';ctx.fillRect(0,0,w,h);
    ctx.globalAlpha=alpha;
    if(mode==='panels') {
      page.layers.filter(l=>l.type==='cell').forEach((c,i)=>frame(ctx,c,size,imgs[i],i));
    } else if(imgs[0]) {
      const img=imgs[0], k=Math.min(w/img.width,h/img.height);
      const iw=contain?img.width*k:w, ih=contain?img.height*k:h;
      ctx.drawImage(img,(w-iw)/2,(h-ih)/2,iw,ih);
    }
    ctx.globalAlpha=1;
    if(mode==='panels'||(mode==='result'&&!page.result?.modelText)) {
      page.layers.filter(l=>l.type==='bubble').forEach(b=>letter(ctx,b,size,strict));
    }
  }

  async function png(page,book,mode) {
    const cv=document.createElement('canvas');
    try {
      await paint(cv,page,book,mode,'',1,{strict:true});
      const blob=await new Promise(resolve=>cv.toBlob(resolve,'image/png'));
      if(!blob) throw Error('PNG 编码失败');
      return blob;
    } finally { cv.width=cv.height=0; }
  }

  // PNG 本身已压缩。逐页写入 ZIP 的 STORE 条目，只保留压缩后的图片与目录。
  async function bookZip(book,mode,onPage,cancelled) {
    const files=[], directory=[], count=book.pages.length;
    const table=Uint32Array.from({length:256},(_,v)=>{
      for(let k=0;k<8;k++) v=(v>>>1)^((v&1)?0xedb88320:0);
      return v;
    });
    const now=new Date();
    const time=(now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1);
    const date=((now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
    let offset=0, dirSize=0;
    for(const [i,page] of book.pages.entries()) {
      if(cancelled()) return;
      onPage(i);
      const blob=await png(page,book,mode);
      if(cancelled()) return;
      const bytes=new Uint8Array(await blob.arrayBuffer());
      let crc=0xffffffff;
      for(let n=0;n<bytes.length;n++) crc=table[(crc^bytes[n])&255]^(crc>>>8);
      const name=new TextEncoder().encode(String(i+1).padStart(Math.max(3,String(count).length),'0')+'.png');
      const local=new DataView(new ArrayBuffer(30)), entry=new DataView(new ArrayBuffer(46));
      local.setUint32(0,0x04034b50,true);
      local.setUint16(4,20,true);
      local.setUint16(10,time,true);local.setUint16(12,date,true);
      local.setUint32(14,~crc,true);
      local.setUint32(18,blob.size,true);local.setUint32(22,blob.size,true);
      local.setUint16(26,name.length,true);
      entry.setUint32(0,0x02014b50,true);entry.setUint16(4,20,true);
      new Uint8Array(entry.buffer).set(new Uint8Array(local.buffer,4),6);
      entry.setUint32(42,offset,true);
      files.push(local,name,blob);directory.push(entry,name);
      offset+=local.byteLength+name.length+blob.size;
      dirSize+=entry.byteLength+name.length;
      if(offset+dirSize>=0xffffffff || count>=0xffff) throw Error('超出 ZIP32 容量');
    }
    const end=new DataView(new ArrayBuffer(22));
    end.setUint32(0,0x06054b50,true);
    end.setUint16(8,count,true);end.setUint16(10,count,true);
    end.setUint32(12,dirSize,true);end.setUint32(16,offset,true);
    return new Blob([...files,...directory,end],{type:'application/zip'});
  }

  function transform(initial,dir,dx,dy,limits,guides,tolerance) {
    const next=initial.slice();
    for(let j=0;j<2;j++) {
      const a=initial[j], b=initial[j+2], delta=j?dy:dx;
      const snap=v=>{
        const near=guides[j].reduce((best,x)=>Math.abs(x-v)<Math.abs(best-v)?x:best,Infinity);
        return Math.abs(near-v)<tolerance[j]?near:v;
      };
      const lo=limits[j],hi=limits[j+2],min=Math.min(.02,(hi-lo)/3);
      if(dir==='move') {
        let d=delta;
        for(const v of [a,b,(a+b)/2]) {
          const n=snap(v+delta);
          if(n!==v+delta){ d=n-v; break; }
        }
        d=clamp(d,lo-a,hi-b);
        next[j]=Math.max(lo,a+d);next[j+2]=Math.min(hi,b+d);
      } else if(dir.includes(j?'n':'w')) next[j]=clamp(snap(a+delta),lo,b-min);
      else if(dir.includes(j?'s':'e')) next[j+2]=clamp(snap(b+delta),a+min,hi);
    }
    return next;
  }
  return {paint,png,bookZip,srcOf,transform,clearImages:()=>images.clear()};
})();
