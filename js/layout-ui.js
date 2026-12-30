/* 单图与漫画页共用构图编辑器。编辑期间使用工作副本。 */
const layoutEditor = (() => {
  const M=mossLayout, C=layoutCanvas;
  const dlg=document.createElement('dialog');
  dlg.id='layoutDialog';
  dlg.innerHTML=`
    <header class="ly-row"><b id="lyTitle"></b><div id="lyActions" class="ly-row"></div>
      <span class="ly-fill"></span><button class="btn mini" data-do="undo">撤销</button><button class="btn mini" data-do="redo">重做</button>
      <button class="btn mini" data-do="json">JSON</button>
      <button class="btn mini" data-do="close">取消</button>
      <button class="btn mini" id="lyRewrite" data-do="rewrite">AI 重写构图</button>
      <button class="btn mini primary" id="lyApply" data-do="apply"></button>
    </header>
    <div class="ly-main">
      <aside id="lyLeft">
        <section id="lyGlobalSection"><strong><label for="lyGlobal">全局需求</label></strong>
          <div class="ly-field"><textarea id="lyGlobal" data-field="globalRequest" rows="5"></textarea></div>
        </section>
        <div id="lyLayers"></div>
        <section id="lyRefs" hidden><strong>生成图</strong><div class="ly-refs"></div></section>
      </aside>
      <section class="ly-center">
        <div class="ly-row" id="lyTools"></div>
        <div id="lyStage" tabindex="-1"><div id="lySheet"><canvas id="lyCanvas"></canvas><div id="lyOverlays"></div><div id="lyBoxes"></div></div></div>
        <div class="ly-row ly-foot">
          <button class="btn mini" data-do="minus">−</button><button class="btn mini" data-do="zoom" id="lyZoom"></button><button class="btn mini" data-do="plus">＋</button>
          <label>底图 <input id="lyAlpha" type="range" min="0" max="100"></label>
          <label><input type="checkbox" id="lySnap" checked>吸附</label>
          <label><input type="checkbox" id="lyPreview">预览</label>
        </div>
      </section>
      <aside id="lyRight">
        <section id="lyRequest"><strong><label for="lyNote">补充需求</label></strong>
          <div class="ly-field"><textarea id="lyNote" rows="2"></textarea></div>
        </section>
        <div id="lyInspector"></div>
      </aside>
    </div>
    <div id="lyError" role="alert"></div>
    <div id="lyCode" hidden><div class="ly-row"><b>MOSS JSON</b><span class="ly-fill"></span><button class="btn mini" data-do="copy">复制</button><button class="btn mini" data-do="back">返回</button></div><textarea readonly></textarea></div>
    <input id="lyFile" type="file" accept="image/*" hidden>`;
  const picker=document.createElement('dialog');
  picker.id='lyCharacters';
  picker.addEventListener('keydown',e=>e.stopPropagation());
  document.body.append(dlg,picker);
  const sheet=$('#lySheet'), stage=$('#lyStage'), boxes=$('#lyBoxes');
  const thumbs=$('#lyRefs .ly-refs');
  let sources=[],upload='';
  let book, manga, idx, zoom, base, mode, selected, drag, save, running, stop, past, future, drawing;
  let letters=false, advanced=false, rewriteRole;
  const page=()=>book.pages[book.at], layers=()=>page().layers, cur=()=>layers()[idx];
  const cells=()=>layers().filter(l=>l.type==='cell');
  const error=e=>{ $('#lyError').textContent=e?.message || String(e||''); };
  const types={character:'角色',object:'道具',text:'文字',ui:'UI',inset:'画中画',photo_background:'背景',cell:'分格',bubble:'气泡'};
  const singleTypes=['character','object','text','ui','inset','photo_background'];
  function btn(id,title,active=false,disabled=false) {
    return `<button class="btn mini${active?' primary':''}" data-do="${id}" ${disabled?'disabled':''}>${esc(title)}</button>`;
  }
  function field(label,key,v,opts,extra='') {
    const bind=`data-field="${key}" ${extra}`;
    let input;
    if(opts==='area') input=`<textarea ${bind} rows="4">${esc(v)}</textarea>`;
    else if(typeof opts==='object') input=`<select ${bind}>${Object.entries(opts).map(([k,t])=>`<option value="${esc(k)}" ${String(v)===k?'selected':''}>${esc(t)}</option>`).join('')}</select>`;
    else input=`<input ${bind} type="${opts||'text'}" value="${esc(v)}">`;
    return `<label class="ly-field">${label}${input}</label>`;
  }
  const group=(name,body)=>`<section><strong>${name}</strong>${body}</section>`;
  function remember() {
    past.push(JSON.stringify({book,idx}));
    if(past.length>35) past.shift();
    future=[];
  }
  function restore(from,to) {
    if(!from.length) return;
    to.push(JSON.stringify({book,idx}));
    ({book,idx}=JSON.parse(from.pop()));
    selected=[idx];render();
  }
  function open(data,comic,onSave,img='',step=5) {
    book=data;manga=comic;save=onSave;base=img;idx=0;zoom=1;past=[];future=[];
    letters=manga && step===6;advanced=false;
    mode=manga?'panels':'single';selected=[0];drawing=false;
    if(letters) selectLetter();
    $('#lyAlpha').value=manga?100:68;
    $('#lyPreview').checked=false;$('#lyCode').hidden=true;
    $('#lyTitle').textContent=manga?'漫画页':'构图编辑';
    $('#lyRewrite').hidden=$('#lyRequest').hidden=$('#lyGlobalSection').hidden=manga;
    $('#lyNote').value='';
    dlg.querySelector('[data-do="close"]').textContent=manga?'关闭':'取消';
    $('#lyApply').textContent=manga?'保存漫画页':'应用构图';
    error(); dlg.showModal();render();
    $('#lyLeft').scrollTop=$('#lyRight').scrollTop=0;
  }
  function selectLetter() {
    M.syncDialogue(book);
    pick(Math.max(0,layers().findIndex(l=>l.type==='bubble')));
  }
  function single(text,size,onSave,{results=[],img=results[0],role='main',panel}={}) {
    try {
      const {w,h}=size;
      const draft=M.single(text,{w,h});
      const req=role==='reverse'?$('#revReq'):$('#req');
      const original=panel?panel.pose:req.value;
      draft.globalRequest=original;
      M.markDraft(draft);
      rewriteRole=role;
      sources=[...new Set(results.filter(Boolean))];
      $('#lyRefs').hidden=!sources.length;
      thumbs.innerHTML=sources.map((src,i)=>`<button data-ref="${i}" aria-pressed="${src===img}">
        <img loading="lazy" src="${esc(src)}" alt="生成图 ${i+1}"></button>`).join('');
      thumbs.scrollTop=0;
      open({w,h,at:0,pages:[draft]},false,(json,size)=>{
        onSave(draft.prefix+json+draft.suffix,size,json);
        const value=page().globalRequest;
        if(!panel && value!==original) {
          req.value=value;
          req.dispatchEvent(new Event('input',{bubbles:true}));
        }
        if(role==='main') ST.reqLinked=!!value.trim() && value!==REQ_TPL;
      },img);
    } catch(e){ toast(e.message); }
  }
  function left() {
    if(!manga) $('#lyGlobal').value=page().globalRequest;
    let html=group('画幅',`<div class="ly-pair">${field('宽','book.w',book.w,'number','min="16" max="8192" step="16"')}${field('高','book.h',book.h,'number','min="16" max="8192" step="16"')}</div>`);
    if(manga) {
      html+=group('整篇设置',`<div ${advanced?'':'hidden'}>${field('重绘画风','book.style',book.style,M.styles)}
        ${field('重绘文字','book.modelText',book.modelText,{false:'程序排字',true:'模型绘制'})}</div>`+
        field('阅读顺序','book.rtl',book.rtl,{false:'从左至右',true:'从右至左'})+
        `<div class="ly-pair">${field('每页','book.count',book.count,{1:'1 格',2:'2 格',3:'3 格',4:'4 格',5:'5 格',6:'6 格'})}${field('版式','book.pattern',book.pattern,{hero:'主格',rows:'纵排',grid:'双列'})}</div>
        <div class="ly-row">${btn('paginate','自动分页')}${btn('reflow','重排本页')}</div>`);
      html+=group('页面',`<div class="ly-pages">${book.pages.map((p,i)=>btn('page-'+i,`第 ${i+1} 页`,book.at===i)).join('')}</div>
        <div class="ly-row">${btn('new','＋ 页')}${btn('delPage','删页',false,book.pages.length===1)}</div>`);
    }
    html+=group('图层',layers().map((l,i)=>{
      const panel=l.type==='cell'?cmFind(l.ref):null;
      const title=l.type==='cell'?(panel?cmPanelLabel(panel):l.desc):l.type==='bubble'?l.text:layerTitle(l);
      return `<button data-layer="${i}" class="ly-layer ${selected.includes(i)?'on':''}"><em>${i+1}</em><b>${esc(l.type==='bubble'?M.kinds[l.kind]:types[l.type])}</b><span>${esc(title)}</span></button>`;
    }).join(''));
    $('#lyLayers').innerHTML=html;
  }
  const layerTitle=l=>l.cast?.name||l.raw?.text||l.raw?.caption||M.looks[l.type]?.[l.look]?.[0]||'';
  function right() {
    const l=cur();
    let html='';
    if(l) {
      let body='';
      if(l.type==='cell') {
        const refs={'':'独立分格'};
        COMIC.panels.forEach((p,i)=>{refs[p.id]=cmPanelLabel(p,i);});
        if(l.ref&&!cmFind(l.ref)) refs[l.ref]='分镜已移除';
        body+=field('关联分镜','ref',l.ref,refs)+
          `<div class="ly-pair">${field('边框','shape',l.shape,M.shapes)}${field('内容','detail',l.detail,{false:'常规',true:'局部特写'})}</div>`+
          (advanced?field('格内英文描述','desc',l.desc,'area',`placeholder="${esc(M.content(l)||cmFind(l.ref)?.pose||'')}"`):'')+
          field('拼版裁剪','fit',l.fit,{cover:'填满',contain:'完整显示'});
        if(l.fit==='cover') body+=field('水平位置','panX',l.panX,'range')+field('垂直位置','panY',l.panY,'range');
      } else if(l.type==='bubble') {
        const parents={'':'整页'};
        cells().forEach((c,i)=>{parents[c.id]=`第 ${i+1} 格`;});
        body+=`<div class="ly-pair">${field('所属','parent',l.parent,parents)}${field('样式','kind',l.kind,M.kinds)}</div>`+
          field('文字','text',l.text,'area')+field('说话人','speaker',l.speaker)+
          `<div class="ly-pair">${field('排版','vertical',l.vertical,{false:'横排',true:'竖排'})}${field('字号','font',l.font,'number','min="6" max="240"')}</div>`;
        if(!['narration','sfx','free'].includes(l.kind)) body+=field('尾巴','tail',l.tail,{left:'左下',right:'右下',none:'无'});
      } else {
        if(l.type==='character') {
          body+=`<div class="ly-row">${btn('cast','角色库')}${l.cast?`<b class="ly-cast">${esc(l.cast.name)}</b>${btn('uncast','移除')}`:''}</div>`;
        }
        if(M.looks[l.type]) {
          const options=Object.fromEntries(Object.entries(M.looks[l.type]).map(([key,v])=>[key,v[0]]));
          body+=field('样式','look',l.look,options);
        }
        if(l.type==='text'||l.type==='ui') body+=field(l.type==='ui'?'文字（可选）':'文字','raw.text',l.raw.text,'area');
        body+=field(l.type==='inset'?'画中画内容':'描述','raw.caption',l.raw.caption,'area');
      }
      if(l.type!=='photo_background') {
        if(l.box) body+=`<div class="ly-pair">${M.pixels(l.box,book).map((v,i)=>field(['左','上','右','下'][i],'box.'+i,v,'number')).join('')}</div>`;
        if(!manga) body+=btn('toggle',l.box?'移除坐标':'添加坐标');
      }
      body+=`<div class="ly-row">${btn('up','上移',false,!idx)}${btn('down','下移',false,idx===layers().length-1)}${btn('remove','删除')}</div>`;
      html=group(types[l.type]+' · '+(idx+1),body);
    }
    if(!manga||advanced) html+=group(manga?'本页场景':'全局描述',manga?field('','scene',page().scene,'area'):field('','summary',page().doc.summary.caption,'area'));
    $('#lyInspector').innerHTML=html;
  }
  function fit() {
    const k=Math.max(.01,Math.min((stage.clientWidth-48)/book.w,(stage.clientHeight-48)/book.h))*zoom;
    sheet.style.width=book.w*k+'px';sheet.style.height=book.h*k+'px';
    $('#lyZoom').textContent=zoom===1?'适应':Math.round(zoom*100)+'%';
  }
  new ResizeObserver(()=>{if(dlg.open)fit();}).observe(stage);
  function position(el,b) {
    const [x,y,r,t]=b;
    Object.assign(el.style,{left:x*100+'%',top:y*100+'%',width:(r-x)*100+'%',height:(t-y)*100+'%'});
  }
  function draw() {
    const contain=sources.length>0 && !upload;
    C.paint($('#lyCanvas'),page(),book,mode,base,+$('#lyAlpha').value/100,{contain}).catch(error);
    boxes.hidden=$('#lyPreview').checked;
    const overlays=$('#lyOverlays');
    overlays.innerHTML=layers().map((l,i)=>l.box && l.look?
      `<div class="ly-art" data-art="${i}" data-look="${esc(l.look)}"><div>${esc(l.raw.text||'')}</div></div>`:'').join('');
    for(const el of overlays.children) position(el,layers()[el.dataset.art].box);
    boxes.innerHTML=layers().map((l,i)=>{
      if(!l.box) return '';
      const active=selected.includes(i);
      return `<div class="ly-box ${active?'on':''} ${l.type==='bubble'?'ly-bubble':''}" data-index="${i}">
        <span>${i+1} ${types[l.type]}</span>${i===idx?['nw','n','ne','e','se','s','sw','w'].map(d=>`<i data-dir="${d}"></i>`).join(''):''}</div>`;
    }).join('');
    for(const el of boxes.children) position(el,layers()[el.dataset.index].box);
  }
  function render() {
    dlg.dataset.editor=manga?(letters?'letters':'layout'):'single';
    $('#lyActions').innerHTML=manga
      ? btn('layoutStep','5 · 漫画拼版',!letters)+btn('letterStep','6 · 嵌字',letters)
        +btn('png','导出本页 PNG',letters && book.pages.length===1)
        +(letters && book.pages.length>1 ? btn('zip','导出全篇 ZIP',true) : '')+btn('advanced','重绘工具',advanced)
      : btn('load','载入底图')+btn('clear','移除底图');
    dlg.querySelector('[data-do="json"]').hidden=manga&&!advanced;
    if(mode==='result'&&!page().result) mode='panels';
    const scroll=$('#lyLeft').scrollTop;
    left();$('#lyLeft').scrollTop=scroll;right();
    $('#lyTools').innerHTML=manga?
      (page().result?btn('panels','分镜拼版',mode==='panels')+btn('result','整页成图',mode==='result'):'')+
      (letters?'':btn('cell','＋ 分格'))+btn('bubble','＋ 气泡',letters)+
      `<div class="ly-row" ${advanced?'':'hidden'}>${btn('describe','AI 分格写词')+btn('describeAll','全篇写词')+btn('gen','重绘本页')+btn('all','重绘全篇')}</div>`:
      singleTypes.map(t=>btn(t,'＋ '+types[t])).join('');
    if(cur() && cur().type!=='photo_background' && (!letters||cur().type==='bubble')) $('#lyTools').insertAdjacentHTML('beforeend',btn('draw','手绘框',drawing));
    boxes.classList.toggle('drawing',drawing);
    $('[data-do="undo"]').disabled=!past.length;
    $('[data-do="redo"]').disabled=!future.length;
    draw();fit();
    // 重建工具和图层列表后，被替换的按钮会把键盘焦点丢到 body。
    if(dlg.open && document.activeElement===document.body) stage.focus({preventScroll:true});
  }

  const limits=l=>cells().find(c=>c.id===l.parent)?.box || [0,0,1,1];
  // 移动分格时 setBox 会带着气泡一起移动，选中两者也只移动一次。
  const movable=()=>selected.filter(j=>layers()[j]?.box&&!selected.some(k=>layers()[k]?.id && layers()[k].id===layers()[j].parent));
  function nudge(dx,dy) {
    const moves=[];
    for(const j of movable()) {
      const layer=layers()[j];
      const box=C.transform(layer.box,'move',dx/book.w,dy/book.h,limits(layer),[[],[]],[0,0]);
      if(box.some((v,i)=>v!==layer.box[i])) moves.push({layer,box});
    }
    if(!moves.length) return;
    remember();
    for(const {layer,box} of moves) M.setBox(layers(),layer,box);
    render();
  }
  function pick(i,multi=false) {
    if(multi && !selected.includes(i)) selected.push(i);
    else if(multi && selected.length>1) selected=selected.filter(j=>j!==i);
    else selected=[i];
    idx=selected.at(-1);
  }
  function change(el) {
    const key=el.dataset.field;
    if(!key) return;
    const l=cur(), [part,prop]=key.split('.');
    let value=el.value;
    if(el.type==='number'||el.type==='range') value=+value;
    if(['book.rtl','book.modelText','vertical','detail'].includes(key)) value=value==='true';
    if(key==='book.count') value=+value;
    if(part==='box') {
      const b=l.box.slice(),i=+prop;
      const bound=limits(l), k=i%2?book.h:book.w;
      b[i]=M.clamp(value/k,i<2?bound[i]:b[i-2]+1/k,i<2?b[i+2]-1/k:bound[i]);
      M.setBox(layers(),l,b);
    } else if(part==='raw') l.raw[prop]=value;
    else if(part==='book') {
      if(['w','h'].includes(prop)) value=M.clamp(Math.round(value/16)*16,16,8192);
      if(prop==='rtl' && book.rtl!==value) {
        for(const p of book.pages) for(const c of p.layers.filter(l=>l.type==='cell')) {
          const [x,y,r,b]=c.box;
          M.setBox(p.layers,c,[1-r,y,1-x,b]);
        }
      }
      book[prop]=value;
    } else if(key==='globalRequest') page().globalRequest=value;
    else if(key==='scene') page().scene=value;
    else if(key==='summary') page().doc.summary.caption=value;
    else {
      if(key==='ref'&&l.ref!==value) l.desc='';
      if(key==='parent' && l.parent!==value) {
        l.box=M.bubble(cells().find(c=>c.id===value)).box;
        l.fromScript=false;
      }
      l[key]=key==='font'?M.clamp(value,6,240):value;
      if(key==='ref' && (letters || l.dialogueSource)) {
        M.syncDialogue(book);
        pick(layers().indexOf(l));
      }
    }
  }
  let typing;
  function setBase(src,local=false) {
    if(upload) URL.revokeObjectURL(upload);
    upload=local?src:'';
    base=src;
    for(const b of thumbs.children) b.setAttribute('aria-pressed',sources[b.dataset.ref]===src);
    draw();
  }
  dlg.addEventListener('input',e=>{
    const el=e.target;
    if(el.id==='lyPreview'||el.id==='lyAlpha') {draw();return;}
    if(!el.dataset.field || el.type==='number') return;
    if(typing!==el) remember();
    typing=el;
    change(el);draw();
    $('[data-do="undo"]').disabled=false;
    $('[data-do="redo"]').disabled=true;
  });
  dlg.addEventListener('change',e=>{
    const el=e.target;
    if(el.id==='lyFile') {
      if(el.files[0]) {
        setBase(URL.createObjectURL(el.files[0]),true);el.value='';
      }
      return;
    }
    if(!el.dataset.field) return;
    if(el.type==='number') {remember();change(el);}
    typing=null;
    // 文本框失焦时不可替换整个侧栏，否则紧随的按钮点击会丢失。
    if(el.tagName==='SELECT') render();
    else {
      if(el.type==='number') {
        const key=el.dataset.field;
        el.value=key.startsWith('box.')?M.pixels(cur().box,book)[+key.slice(4)]:key.startsWith('book.')?book[key.slice(5)]:cur().font;
        if(key.startsWith('book.') && cur()?.box) M.pixels(cur().box,book).forEach((v,i)=>{
          const box=dlg.querySelector(`[data-field="box.${i}"]`);
          if(box) box.value=v;
        });
        fit();draw();$('[data-do="undo"]').disabled=false;
        $('[data-do="redo"]').disabled=true;
      }
      if(el.tagName==='TEXTAREA' && cur()) {
        const title=dlg.querySelector(`[data-layer="${idx}"] span`);
        if(title && cur().type!=='cell') title.textContent=cur().text||layerTitle(cur());
      }
    }
  });
  boxes.addEventListener('pointerdown',e=>{
    if(drawing && cur() && e.button===0 && !running) {
      const rect=boxes.getBoundingClientRect(), [x,y,r,b]=limits(cur());
      const a=(e.clientX-rect.left)/rect.width,d=(e.clientY-rect.top)/rect.height;
      if(a<x||a>r||d<y||d>b) return;
      e.preventDefault();
      drag={dir:'draw',x:e.clientX,y:e.clientY,w:rect.width,h:rect.height,a,d};
      boxes.setPointerCapture(e.pointerId);
      return;
    }
    const hit=e.target.closest('[data-index]');
    if(!hit||e.button!==0||running) return;
    e.preventDefault();
    stage.focus({preventScroll:true});
    const i=+hit.dataset.index,dir=e.target.dataset.dir||'move';
    if(letters && layers()[i].type==='cell') {pick(i);render();return;}
    if(e.ctrlKey||e.shiftKey||e.metaKey) {pick(i,true);render();return;}
    if(!selected.includes(i)||dir!=='move') pick(i);
    else idx=i;
    const ids=movable();
    const guides=[[0,.5,1],[0,.5,1]];
    layers().forEach((l,j)=>{
      if(!l.box||ids.includes(j)||ids.some(k=>layers()[k].id&&l.parent===layers()[k].id))return;
      guides.forEach((g,d)=>g.push(l.box[d],l.box[d+2]));
    });
    const rect=boxes.getBoundingClientRect();
    drag={dir,ids,guides,x:e.clientX,y:e.clientY,w:rect.width,h:rect.height,start:ids.map(j=>layers()[j].box.slice())};
    boxes.setPointerCapture(e.pointerId);
    render();
  });
  boxes.addEventListener('pointermove',e=>{
    if(!drag) return;
    const {dir,ids,guides,x,y,w,h,start}=drag;
    const dx=(e.clientX-x)/w,dy=(e.clientY-y)/h;
    if(dir==='draw') {
      const [l,t,r,b]=limits(cur()), {a,d}=drag;
      const xx=M.clamp(a+dx,l,r),yy=M.clamp(d+dy,t,b);
      if(Math.abs(a-xx)*w<4||Math.abs(d-yy)*h<4) return;
      if(!drag.moved) {remember();drag.moved=true;}
      M.setBox(layers(),cur(),[Math.min(a,xx),Math.min(d,yy),Math.max(a,xx),Math.max(d,yy)]);
      draw();return;
    }
    if(!drag.moved) {
      if(Math.abs(e.clientX-x)+Math.abs(e.clientY-y)<2) return;
      remember();drag.moved=true;
    }
    const snap=$('#lySnap').checked&&!e.altKey?5:0;
    ids.forEach((j,k)=>{
      const l=layers()[j];
      const b=C.transform(start[k],dir,dx,dy,limits(l),guides,[snap/w,snap/h]);
      M.setBox(layers(),l,b);
    });
    draw();
  });
  boxes.addEventListener('lostpointercapture',()=>{drawing=false;drag=null;render();});

  const compile=()=>manga?M.compilePage(page(),book):M.compileSingle(page(),book);
  function add(layer) {
    layers().push(layer);pick(layers().length-1);$('#lyPreview').checked=false;
  }
  function edit(action) {
    const l=cur(), list=layers();
    if(action==='paginate') {
      book.pages=M.reflowBook(book,COMIC.panels);book.at=0;pick(0);mode='panels';
    } else if(action==='reflow') {
      const frames=M.frames(cells().length,book.pattern,book.rtl);
      cells().forEach((c,i)=>M.setBox(list,c,frames[i]));
      mode='panels';
    } else if(action==='new') {
      book.pages.splice(++book.at,0,...M.paginate([],1,book.pattern,book.rtl));pick(0);mode='panels';
    } else if(action==='delPage') {
      book.pages.splice(book.at,1);book.at=Math.min(book.pages.length-1,book.at);pick(0);
    } else if(action==='cell') {
      add(M.cell('',[.15,.15,.85,.55]));mode='panels';
    } else if(action==='bubble') {
      add(M.bubble(l?.type==='cell'?l:cells().find(c=>c.id===l?.parent)));
    } else if(singleTypes.includes(action)) {
      const entry=M.newLayer(action);
      const bg=list.findIndex(x=>x.type==='photo_background');
      if(bg>=0 && entry.box) {list.splice(bg,0,entry);pick(bg);$('#lyPreview').checked=false;}
      else add(entry);
    } else if(action==='uncast') delete l.cast;
    else if(action==='toggle') l.box=l.box?null:M.newLayer(l.type).box;
    else if(action==='remove') {
      const parents=new Set(selected.map(i=>list[i]?.id).filter(Boolean));
      page().layers=list.filter((x,i)=>!selected.includes(i)&&!parents.has(x.parent));
      pick(Math.max(0,Math.min(idx,layers().length-1)));
    } else if(action==='up'||action==='down') {
      const n=idx+(action==='up'?-1:1);
      list.splice(idx,1);list.splice(n,0,l);pick(n);
    }
  }
  function persist() {
    COMIC.book=clone(book);saveComic();saveComic.flush();
    const saved=store.get('comic',null);
    if(saved?.id!==COMIC.id || JSON.stringify(saved.book)!==JSON.stringify(book)) throw Error('漫画页存档写入失败');
    cmSyncProgress();
  }
  async function generate() {
    const pos=compile(), label=`漫画页 ${book.at+1}`;
    const res=await comfyRunOne({pos,neg:cmNegForPrompt(pos),label,req:page().scene,w:book.w,h:book.h,charLora:cmCharLoraActive(),
      saveOpt:{subdir:cmFolderName(),saveAs:`page_${String(book.at+1).padStart(3,'0')}_${cmStamp()}_${Date.now()%60000}`}},
      {isAborted:()=>stop,onStatus:t=>{ $('#lyTitle').textContent=`${label} · ${t}`; }});
    page().result={url:res.urls[0],full:res.fullUrls[0],savedPath:res.saved?.[0],seed:res.seed,modelText:book.modelText,w:book.w,h:book.h};
    mode='result';persist();
  }
  async function run(action) {
    if(action!=='zip' && (cmPipeBusy||cmHelperBusy||cmImgDraining||aiBusy||genBusy)) throw Error('当前有任务正在运行');
    if(action==='all') {
      for(const [i,p] of book.pages.entries()) {
        try { M.compilePage(p,book); }
        catch(e) { book.at=i;pick(0);mode='panels';render();throw e; }
      }
    }
    if(action!=='zip' && action!=='rewrite') remember();
    running=action;stop=false;
    const cancel=$('[data-do="close"]');
    cancel.textContent='中断';
    const locked=[...dlg.querySelectorAll('header button:not([data-do="close"]):enabled')];
    locked.forEach(b=>b.disabled=true);
    dlg.querySelector('.ly-main').inert=true;
    try {
      if(action==='rewrite') {
        $('#lyRewrite').textContent='重写中…';
        const global=page().globalRequest;
        const next=await M.rewrite(page(),book,$('#lyNote').value.trim(),rewriteRole,global===REQ_TPL?'':global.trim());
        if(stop) return;
        remember();
        book.pages[book.at]=next;
        $('#lyPreview').checked=false;
      } else if(action==='zip') {
        let current=book.at;
        try {
          const blob=await C.bookZip(book,mode,i=>{
            current=i;
            $('#lyTitle').textContent=`导出 ${i+1} / ${book.pages.length}`;
          },()=>stop);
          if(blob && !stop) cmDownloadBlob(cmFolderName()+'.zip',blob,blob.type);
        } catch(e) {
          if(!stop) {book.at=current;pick(0);throw e;}
        }
      } else if(action==='describe') await M.describe(page(),book,book.at);
      else if(action==='all' || action==='describeAll') {
        for(let i=0;i<book.pages.length&&!stop;i++) {
          book.at=i;pick(0);draw();
          if(action==='describeAll') {
            $('#lyTitle').textContent=`写词 ${i+1} / ${book.pages.length}`;
            await M.describe(page(),book,i);
          } else await generate();
          draw();
        }
      } else await generate();
    } catch(e) {
      if(action!=='rewrite' || !stop) throw e;
    } finally {
      dlg.querySelector('.ly-main').inert=false;
      running=''; cancel.textContent=manga?'关闭':'取消';
      $('#lyTitle').textContent=manga?'漫画页':'构图编辑';
      $('#lyRewrite').textContent='AI 重写构图';
      locked.forEach(b=>b.disabled=false);render();
    }
  }
  function close() {
    if(running) {
      stop=true;
      if(running==='rewrite'||running.startsWith('describe')) aiStopNow('layout');
      else if(running!=='zip') comfyAbortCurrent('comic');
      return;
    }
    dlg.close();
    sources=[];thumbs.replaceChildren();$('#lyRefs').hidden=true;
    if(upload) URL.revokeObjectURL(upload);
    C.clearImages();
    upload='';base='';drag=null;typing=null;past=[];future=[];book=null;save=null;
  }
  async function action(id) {
    error();
    if(id==='close') return close();
    if(running)return;
    if(id==='draw') {drawing=!drawing;$('#lyPreview').checked=false;render();return;}
    if(id==='clear') return setBase('');
    drawing=false;
    if(id==='layoutStep'||id==='letterStep') {
      letters=id==='letterStep';advanced=false;
      if(letters) selectLetter();else pick(0);
      $('#lyPreview').checked=false;
      render();return;
    }
    if(id==='advanced') {advanced=!advanced;render();return;}
    if(id==='cast') {
      openCharPicker(c=>{
        remember();
        cur().cast=M.castOf(c);
        picker.close();
        render();
      },picker);
      return;
    }
    if(id==='apply') {
      if(manga) persist();else {M.checkSize(book);save(compile(),{w:book.w,h:book.h});}
      return close();
    }
    if(id==='undo') return restore(past,future);
    if(id==='redo') return restore(future,past);
    if(id==='load') return $('#lyFile').click();
    if(id==='json') {
      M.checkSize(book);
      $('#lyCode textarea').value=compile();$('#lyCode').hidden=false;return;
    }
    if(id==='copy') return navigator.clipboard.writeText($('#lyCode textarea').value);
    if(id==='back') {$('#lyCode').hidden=true;stage.focus({preventScroll:true});return;}
    if(id==='png') {
      const filename=`${cmFolderName()}_${String(book.at+1).padStart(3,'0')}.png`;
      const blob=await C.png(page(),book,mode);
      cmDownloadBlob(filename,blob,'image/png');return;
    }
    if(['rewrite','describe','describeAll','gen','all','zip'].includes(id)) return run(id);
    if(id==='panels'||id==='result') mode=id;
    else if(id.startsWith('page-')) {
      book.at=+id.slice(5);pick(0);
      if(letters) selectLetter();
      if(!page().result) mode='panels';
    } else if(['zoom','minus','plus'].includes(id)) zoom=id==='zoom'?1:M.clamp(zoom*(id==='minus' ? .8 : 1.25),.5,5);
    else { remember();edit(id); }
    render();
  }
  dlg.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b) return;
    if(b.dataset.ref!=null) return setBase(sources[b.dataset.ref]);
    if(b.dataset.layer!=null) {drawing=false;pick(+b.dataset.layer,e.ctrlKey||e.shiftKey||e.metaKey);render();}
    if(b.dataset.do) action(b.dataset.do).catch(error);
  });
  dlg.addEventListener('cancel',e=>{e.preventDefault();close();});
  dlg.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.defaultPrevented||running||drag||!dlg.open||picker.open||!$('#lyCode').hidden) return;
    if(window.__WB_LAYOUT_SHORTCUTS__) return window.__WB_LAYOUT_SHORTCUTS__(e,nudge);
    if(e.target.closest('textarea,input,select,[contenteditable]')) return;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z') {
      e.preventDefault(); action(e.shiftKey?'redo':'undo').catch(error);
    }
    if(e.key==='Delete'&&cur()) action('remove').catch(error);
  });

  function applyMain(cap,size) {
    ST.prevShot=composeShot();
    ST.caption=cap;ST.override='';ST.handEdited=false;ST.reqLinked=false;
    const body=$('#finalBody');
    body.classList.remove('edit');body.removeAttribute('contenteditable');body.dataset.diff='';
    if(currentSize().w!==size.w || currentSize().h!==size.h) applySizeWH(size.w,size.h);
    rewriteResetVer();renderMoss();renderFinal();saveWork();
  }
  function main() {
    const text=$('#finalBody').classList.contains('edit')?$('#finalBody').innerText:ST.override||ST.caption;
    const cap=stripFixedPos(text), sent=mossSendText(cap);
    const matches=it=>{
      const pos=stripFixedPos(it.meta?.pos);
      return pos && (pos===cap || pos===sent);
    };
    // 本批次保留可用的成图，历史只补同一份提示词的结果。优先显示最近的匹配图。
    const batch=shotsAsItems().reverse().filter(it=>it.full && !it.meta?.downloading);
    const history=allHistItems().filter(matches);
    const first=batch.find(matches) || history[0] || batch[0];
    single(cap,currentSize(),applyMain,{results:[first,...batch,...history].map(it=>it?.full)});
  }
  $('#btnLayout').onclick=main;
  $('#btnLayoutMoss').onclick=main;
  $('#btnRevLayout').onclick=()=>{
    const s=revCurrentSnap();
    single(s?.cap||'',revExactSize(s?.size)||currentSize(),(cap,size,json)=>{
      applyMain(cap,size);
      revRewriteResetVer();
      revApplySnap({...s,cap,moss:true,neg:s?.neg||ST.neg,json:JSON.parse(json),size:`${size.w}x${size.h}`});
    },{img:revImg.url,role:'reverse'});
  };
  $('#lbLayout').onclick=()=>{
    const it=lbItems[lbAt], m=it?.meta;
    single(stripFixedPos(m?.pos||''),m?.w&&m.h?{w:+m.w,h:+m.h}:currentSize(),(cap,size)=>{
      applyMain(cap,size);closeLightbox();
    },{img:it?.full});
  };
  function pages(step=5) {
    if(cmPipeBusy||cmHelperBusy||cmImgDraining) return toast('当前有任务正在运行');
    const {w,h}=cmCurrentSize();
    const draft=COMIC.book?clone(COMIC.book):{w,h,at:0,count:3,pattern:'hero',style:'color',rtl:false,modelText:false,
      pages:M.paginate(COMIC.panels,3,'hero',false)};
    const order=COMIC.panels.map(p=>p.id);
    if(draft.panelOrder && JSON.stringify(draft.panelOrder)!==JSON.stringify(order)) {
      draft.pages=M.reflowBook(draft,COMIC.panels);
      draft.at=Math.min(draft.at,draft.pages.length-1);
    }
    draft.panelOrder=order;
    open(draft,true,null,'',step);
  }
  $('#btnCmPages').onclick=()=>pages();
  function panel(p) {
    const results=[cmPanelImg(p),...p.imgs].map(C.srcOf).filter(Boolean);
    single(p.prompt,cmCurrentSize(),(cap,size)=>{
      if(size.w!==cmCurrentSize().w||size.h!==cmCurrentSize().h) {
        const ratio=sizeToRatio(size.w,size.h);
        cmApplySizeRatio(ratio.rw,ratio.rh,ratio.rbase,false);
      }
      p.pose=page().globalRequest;
      cmSetPrompt(p,cap);cmPatchCard(p.id);saveComic();
    },{results,role:'exec',panel:p});
  }
  return {panel,pages};
})();
