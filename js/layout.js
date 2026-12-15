/* 编辑态框为左上原点的相对 xyxy，只有进出 MOSS 时转换成画布中心 yxyx。
   单图保留完整原稿；漫画页只引用分镜 id，生成独立的 Layout。 */
const mossLayout = (() => {
  const shapes = { rect:'矩形', slant:'斜切', circle:'椭圆', bleed:'出血' };
  const kinds = { speech:'对白', quiet:'轻声', shout:'喊叫', thought:'心声', narration:'旁白', sfx:'拟声词', free:'裸字' };
  const styles = { color:'彩色', mono:'黑白网点', line:'线稿' };
  // 用可读的英文样式句往返编辑，不向 MOSS 写入额外字段或标签。
  const looks={
    text:{
      plain:['自定义',''],
      title:['海报标题','Large bold display lettering with a crisp outline and tight tracking.'],
      subtitle:['电影字幕','Centered white subtitles with a thin black outline along the baseline.'],
      speech:['漫画气泡','A white speech balloon with a black ink edge and centered dark lettering.'],
      hand:['手写便签','Slanted handwritten lettering in dark ink on a pale yellow paper note.']
    },
    ui:{
      glass:['毛玻璃卡片','A translucent frosted glass interface card with rounded corners and a fine white rim.'],
      chat:['聊天消息','A teal chat message bubble with rounded corners, left-aligned white type and a short tail.'],
      hud:['科幻 HUD','A floating sci-fi HUD with cyan corner brackets, luminous hairlines and a dark transparent surface.'],
      game:['游戏对话框','A dark navy game dialogue panel with a double gold frame and ivory typography.']
    },
    inset:{
      detail:['局部特写','A picture-in-picture close-up of a detail from the main scene inside a thin white frame.'],
      round:['圆形放大','A circular magnified inset with a white rim showing a detail from the main scene.'],
      cutaway:['独立小窗','A separate picture-in-picture scene with its own viewpoint inside a black rectangular border.']
    }
  };
  const lookOf=l=>looks[l.type]?.[l.look]?.[1]||'';
  const castName=c=>charTrigParts(c)[0]?.replace(/\s*\([^)]*\)\s*$/,'')||c.en;
  const castTag=c=>charTrigParts(c).join(', ');
  const castIndex=new Map();
  function findCast(caption,summary) {
    if(!caption.includes('.')) return;
    if(!castIndex.size) for(const c of CHARS) {
      const subject=castName(c);
      if(!subject || !c.tr) continue;
      if(!castIndex.has(subject)) castIndex.set(subject,[]);
      castIndex.get(subject).push(c);
    }
    // 同名角色由 summary 中的作品触发词区分。
    for(const end of caption.matchAll(/\.(?: |$)/g)) {
      const matches=castIndex.get(caption.slice(0,end.index));
      const found=matches?.find(c=>summary.includes(castTag(c)));
      if(found) return found;
    }
  }
  function readLayer(item,box,summary) {
    const l={type:item.label,raw:item,box};
    if(item.label==='character') {
      const caption=String(item.caption||'');
      const c=findCast(caption,summary);
      if(c) {
        l.cast=castOf(c);
        item.caption=caption.slice(l.cast.subject.length+1).trimStart();
      }
    }
    if(!['text','object'].includes(item.label)) return l;
    if(item.label==='text') l.look='plain';
    for(const [type,options] of Object.entries(looks)) {
      if((type==='text' && item.label!=='text') || (type==='inset' && item.label!=='object')) continue;
      for(const [key,[,sentence]] of Object.entries(options)) {
        if(sentence && (item.caption===sentence || item.caption?.startsWith(sentence+' '))) {
          item.caption=item.caption.slice(sentence.length).trimStart();
          return {...l,type,look:key};
        }
      }
    }
    return l;
  }
  function castOf(c) {
    return {name:c.name,work:c.cp,subject:castName(c),trigger:castTag(c),features:charInsertList(c).slice(charTrigParts(c).length)};
  }
  function newLayer(type) {
    const box={text:[.12,.76,.88,.89],ui:[.1,.63,.9,.88],inset:[.56,.06,.95,.34],photo_background:null};
    return {type,look:Object.keys(looks[type]||{})[0],raw:{label:type,caption:'',...(type==='text'?{text:''}:{})},
      box:type in box?box[type]:[.2,.15,.8,.85]};
  }
  const clamp = (n,a=0,b=1) => Math.max(a,Math.min(b,n));
  const xy = ([t,l,b,r],{w,h}) => [l/w+.5,t/h+.5,r/w+.5,b/h+.5];
  const yx = ([l,t,r,b],{w,h}) => [(t-.5)*h,(l-.5)*w,(b-.5)*h,(r-.5)*w].map(Math.round);
  const pixels = (box,{w,h}) => box.map((v,i)=>Math.round(v*(i%2?h:w)));
  function checkSize({w,h}) {
    if (![w,h].every(n=>Number.isInteger(n) && n>=16 && n<=8192 && n%16===0))
      throw Error(`画幅 ${w}×${h} 必须为 16 至 8192 的 16 倍数`);
  }
  function checked(layer,size,i) {
    const box = layer.box;
    if (!box || box.length!==4 || !box.every(Number.isFinite) || box.some(n=>n < -1e-7 || n > 1+1e-7))
      throw Error(`第 ${i+1} 个框超出画布`);
    const b = yx(box,size);
    if (b[0]>=b[2] || b[1]>=b[3]) throw Error(`第 ${i+1} 个框尺寸无效`);
    return b;
  }
  function single(raw,size) {
    const {doc:parsed,prefix,suffix,text}=mossLayoutParts(raw);
    const doc = parsed || {summary:{meta:['anime illustration'],canvas:'single',caption:text},items:[]};
    if (!doc?.summary || typeof doc.summary!=='object' || !Array.isArray(doc.items)) throw Error('缺少 summary 或 items');
    if ((doc.bbox_format && doc.bbox_format!=='yxyx') || (doc.bbox_coord_space && doc.bbox_coord_space!=='abs_centralized'))
      throw Error('仅支持 abs_centralized / yxyx');
    const layers = doc.items.map(item=>{
      if (!item || !MOSS_JSON_LABELS.includes(item.label)) throw Error(`label 无效：${item?.label}`);
      const b = item.bbox;
      if (b!=null && !(Array.isArray(b) && b.length===4 && b.every(Number.isFinite))) throw Error('bbox 必须是 4 个数字');
      return readLayer(item,b ? xy(b,size) : null,String(doc.summary.caption||''));
    });
    for(const l of layers) {
      if(!l.cast) continue;
      const tag=l.cast.trigger+'. ';
      if(doc.summary.caption.startsWith(tag)) doc.summary.caption=doc.summary.caption.slice(tag.length);
    }
    doc.items=[]; // 保持 JSON 字段顺序，避免重新应用后同一提示词无法匹配成图。
    return {doc,layers,prefix,suffix};
  }
  function compileSingle(page,size) {
    const doc = clone(page.doc);
    const identities=[...new Set(page.layers.map(l=>l.cast?.trigger).filter(t=>t && !doc.summary.caption?.includes(t)))];
    if(identities.length) doc.summary.caption=identities.map(t=>t+'. ').join('')+(doc.summary.caption||'');
    doc.items = page.layers.map((layer,i)=>{
      const item = clone(layer.raw);
      if(layer.type==='inset'||layer.type==='ui') {
        item.label=layer.type==='ui' && item.text?.trim()?'text':'object';
        if(item.label==='object') delete item.text;
      }
      const prefix=layer.cast?layer.cast.subject+'.':lookOf(layer);
      if(prefix && !item.caption?.startsWith(prefix)) item.caption=[prefix,item.caption].filter(Boolean).join(' ');
      if (!String(item.caption || '').trim()) throw Error(`第 ${i+1} 项缺少描述`);
      if (layer.box) item.bbox = checked(layer,size,i);
      else delete item.bbox;
      return item;
    });
    mossSyncBboxMeta(doc);
    const text = JSON.stringify(doc), result = mossJsonOf(text);
    if (!result.ok) throw Error(result.why);
    return text;
  }

  // 快照随编辑副本一起撤销，编译时只取 doc 和 raw，不把编辑标记传给生图工作流。
  function markDraft(page) {
    page.initialSummary=page.doc.summary.caption;
    for(const l of page.layers) l.initial={caption:l.raw.caption,text:l.raw.text,box:l.box?.slice(),look:l.look,cast:l.cast?.trigger};
  }
  const rewriteSystem=`你是 MOSS 单图构图编辑。根据当前工作稿和补充需求，调用 finish 一次，返回全局描述 summary、镜头 shot 和逐层描述 layers。
上一版提示词是由另一个能力较弱的模型写的，请你独立审视这份初稿。
globalRequest 是整幅画的需求，request 是本次补充，冲突时以本次补充和手动图层为准。cast 是该层从角色库选定的身份，优先于旧描述。按可见性把 features 改写成自然英文外观句。角色层描述直接写可见外观与动作，程序会将已绑定角色的身份和作品写入 summary 开头，角色名写入该层句首。
style 是该层指定的样式，程序会写入样式原句，caption 只补充具体内容。ui 是界面叠层，可有文字或仅有图形。inset 是画中画，明确框内独立视角或放大的具体细节，不要将框内主体当成主画面新增的人物。文字原文仅用作画面内容。
优先满足补充需求和本次手改的内容，其次确保画面合理，再尽量贴合手绘框，旧稿中冲突的叙述最后考虑。edited 标明改动字段，added 是新增图层。以当前图层为准，不恢复已移除的内容。未涉及的细节、人物身份和画风原样保留。
按画面视角判断左右。box 是左上原点的整数像素 [左,上,右,下]。保留相对站位、主体占比和构图重心。根据自然比例、动作支撑、透视、遮挡与文字可读性作必要微调，合理的框保持原位。框不得超出画幅。无框图层不加框。每个 id 原样返回一次，严禁调换身份。
将中文要求落实为自然英文视觉描述。summary 保留身份标签，概括画风、色光、场景、人物关系与裁切。shot.camera 写景别机位和裁切，composition 写站位占比与留白，action 写各主体动作与视线。各层 caption 同步修正方位、姿态、受光与可见细节。文字层只描述载体、字形与布局，原文由程序保留。只描述可见的定格画面，正向表达，省略质量词、权重、画师名。仅交付结构化结果。`;
  const rewriteTool={type:'function',function:{name:'finish',description:'提交构图修订',parameters:{
    type:'object',required:['summary','shot','layers'],properties:{
      summary:{type:'string'},
      shot:{type:'object',required:['camera','composition','action'],properties:{
        camera:{type:'string'},composition:{type:'string'},action:{type:'string'}
      }},
      layers:{type:'array',items:{type:'object',required:['id','caption'],properties:{
        id:{type:'integer'},caption:{type:'string'},box:{type:'array',items:{type:'integer'},description:'已有框的最终像素坐标 [左,上,右,下]'}
      }}}
    }
  }}};
  async function rewrite(page,size,request,role,globalRequest='') {
    checkSize(size);
    if(!page.layers.length) throw Error('缺少图层');
    const layers=page.layers.map((l,i)=>{
      if(l.type==='text' && !l.raw.text?.trim()) throw Error(`第 ${i+1} 项缺少文字原文`);
      const edited=l.initial?['caption','text'].filter(k=>l.initial[k]!==l.raw[k]):['added'];
      if(l.initial && String(l.initial.box||'')!==String(l.box||'')) edited.push('box');
      if(l.initial && l.initial.look!==l.look) edited.push('style');
      if(l.initial && l.initial.cast!==l.cast?.trigger) edited.push('cast');
      return {id:i+1,label:l.type,caption:l.raw.caption,text:l.raw.text,cast:l.cast,style:lookOf(l)||undefined,edited,box:l.box?pixels(l.box,size):undefined};
    });
    const input={globalRequest,request,width:size.w,height:size.h,summary:page.doc.summary,summaryEdited:page.initialSummary!==page.doc.summary.caption,
      shot:page.doc.shot,layers};
    const res=await cmCallAiJob(JSON.stringify(input),'AI 重写构图',{
      owner:'layout',role,customFinish:true,sys:rewriteSystem,tools:[rewriteTool],noCtx:true,noReplay:true
    });
    const data=res.type==='finish'?res.data:cmExtractJsonText(res.text);
    const valid=s=>typeof s==='string' && s.trim();
    const fields=['camera','composition','action'];
    if(!valid(data?.summary)||!fields.every(k=>valid(data.shot?.[k]))) throw Error('缺少全局描述或镜头描述');
    if(!Array.isArray(data.layers)||data.layers.length!==layers.length) throw Error('返回的图层数量不符');
    const byId=new Map(data.layers.map(l=>[l?.id,l]));
    const next=clone(page);
    next.doc.summary.caption=data.summary.trim();
    next.doc.shot={...page.doc.shot};
    for(const k of fields) next.doc.shot[k]=data.shot[k].trim();
    next.layers.forEach((l,i)=>{
      const item=byId.get(i+1);
      if(!valid(item?.caption)) throw Error(`第 ${i+1} 项缺少描述`);
      l.raw.caption=item.caption.trim();
      // 模型只更新已有框和描述，保留文字原文、图层类型及顺序。
      if(l.box && item.box!=null) {
        const b=item.box;
        if(!Array.isArray(b)||b.length!==4||!b.every(Number.isInteger)) throw Error(`第 ${i+1} 个框坐标无效`);
        l.box=b.map((v,j)=>v/(j%2?size.h:size.w));
      }
    });
    compileSingle(next,size);
    markDraft(next);
    return next;
  }

  function frames(n,pattern='hero',rtl=false) {
    const rows = [];
    for (let i=0;i<n;) {
      const count = pattern==='rows' || (n%2 && i===0 && pattern==='hero') ? 1 : Math.min(2,n-i);
      rows.push(count);
      i+=count;
    }
    const g=.018, big=pattern==='hero' && rows[0]===1 && rows.length>1;
    const unit=(1-g*(rows.length+1))/(rows.length+(big ? .45 : 0));
    let top=g;
    return rows.flatMap((count,row)=>{
      const height=unit*(big && !row ? 1.45 : 1), width=(1-(count+1)*g)/count;
      const boxes=Array.from({length:count},(_,i)=>{
        const x=g+(width+g)*(rtl?count-1-i:i);
        return [x,top,x+width,top+height];
      });
      top+=height+g;
      return boxes;
    });
  }
  const cell = (ref,box) => ({type:'cell',id:cmUid('box'),ref,box,shape:'rect',desc:'',detail:false,fit:'cover',panX:50,panY:50});
  function paginate(panels,n,pattern,rtl) {
    if (!Number.isInteger(n) || n<1 || n>6) throw Error('每页分格数无效');
    const pages=[];
    for(let i=0;i<Math.max(1,panels.length);i+=n) {
      const slice=panels.slice(i,i+n);
      const boxes=frames(slice.length || 1,pattern,rtl);
      pages.push({scene:'', layers:boxes.map((b,j)=>cell(slice[j]?.id || '',b))});
    }
    return pages;
  }
  // 按分镜 id 重分页，保留每格已编辑的描述、裁剪和气泡。独立格也保留。
  function reflowBook(book,panels) {
    if(!Number.isInteger(book.count)||book.count<1||book.count>6) throw Error('每页分格数无效');
    const old=book.pages.flatMap(p=>p.layers);
    const remaining=old.filter(l=>l.type==='cell');
    const ordered=panels.map(p=>{
      const i=remaining.findIndex(c=>c.ref===p.id);
      return i<0 ? cell(p.id,[0,0,1,1]) : remaining.splice(i,1)[0];
    });
    ordered.push(...remaining.filter(c=>c.ref ? panels.some(p=>p.id===c.ref) : c.desc || old.some(b=>b.parent===c.id)));
    if(!ordered.length) ordered.push(cell('',[0,0,1,1]));
    const pages=[];
    for(let i=0;i<ordered.length;i+=book.count) {
      const slice=ordered.slice(i,i+book.count);
      const framesForPage=frames(slice.length,book.pattern,book.rtl);
      const prev=book.pages[pages.length];
      const layers=[...slice];
      slice.forEach((c,j)=>{
        layers.push(...old.filter(l=>l.parent===c.id));
        setBox(layers,c,framesForPage[j]);
      });
      layers.push(...(prev?.layers || []).filter(l=>l.type==='bubble'&&!l.parent));
      pages.push({scene:prev?.scene||'',layers});
    }
    for(const p of book.pages.slice(pages.length)) {
      pages.at(-1).layers.push(...p.layers.filter(l=>l.type==='bubble'&&!l.parent));
    }
    return pages;
  }
  function setBox(layers,layer,box) {
    const old=layer.box;
    if(layer.type==='cell' && old) {
      for(const b of layers.filter(b=>b.parent===layer.id)) {
        b.box=b.box.map((v,i)=>{
          const j=i%2;
          return box[j]+(v-old[j])/(old[j+2]-old[j])*(box[j+2]-box[j]);
        });
      }
    }
    layer.box=box;
  }
  function bubble(parent) {
    const [x,y,r,b]=parent?.box || [0,0,1,1];
    return {type:'bubble',parent:parent?.id || '',box:[x+.05*(r-x),y+.05*(b-y),x+.49*(r-x),y+.37*(b-y)],
      text:'',kind:'speech',speaker:'',vertical:false,tail:'right',font:32};
  }
  // 分镜台词变动时才同步。保留用户拖过的位置、样式，以及另加的独立气泡。
  function syncDialogue(book) {
    for (const page of book.pages) {
      for (const cell of page.layers.filter(l=>l.type==='cell')) {
        const panel=cmFind(cell.ref);
        if(!panel) continue;
        const src=panel.dialogue?.trim() || '';
        if (src===(cell.dialogueSource || '')) continue;
        const old=page.layers.filter(l=>l.parent===cell.id && l.fromScript);
        const lines=src.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
        const [x,y,r,b]=cell.box, w=r-x,h=b-y;
        lines.forEach((line,i)=>{
          const match=line.match(/^([^:：]{1,20})[:：]\s*(.+)$/);
          const who=match?.[1].trim() || '';
          const kind=({__proto__:null,旁白:'narration',心声:'thought',拟声词:'sfx'})[who] || 'speech';
          const l=old[i] || bubble(cell);
          if(!old[i]) {
            const right=Boolean(i%2)!==book.rtl;
            const top=.04+Math.floor(i/2)*(.88/Math.max(2,Math.ceil(lines.length/2)));
            const bottom=top+Math.min(.29,.8/Math.ceil(lines.length/2));
            l.box=[x+w*(right ? .54 : .04),y+h*top,x+w*(right ? .96 : .46),y+h*bottom];
            l.tail=right?'left':'right';
            l.fromScript=true;
            page.layers.push(l);
          }
          if(l.lineSource===line) return;
          l.lineSource=line;
          l.text=match?.[2] || line;
          l.speaker=kind==='speech' ? who : '';
          if(!old[i] || l.sourceKind!==kind) l.kind=kind;
          l.sourceKind=kind;
        });
        const removed=new Set(old.slice(lines.length));
        page.layers=page.layers.filter(l=>!removed.has(l));
        cell.dialogueSource=src;
      }
    }
  }
  function position(box) {
    const [x,y,r,b]=box;
    const axis=(v,lo,hi)=>v<.39 ? lo : v>.61 ? hi : 'center';
    return `${axis((y+b)/2,'upper','lower')} ${axis((x+r)/2,'left','right')}`;
  }
  const words = {
    speech:'white oval speech balloon', quiet:'dashed whisper balloon', shout:'jagged shout balloon',
    thought:'cloud thought balloon', narration:'rectangular narration box', sfx:'bold expressive sound effect', free:'lettering on the artwork'
  };
  function lettering(layers) {
    return layers.filter(l=>l.type==='bubble').map(l=>{
      const parent=layers.filter(x=>x.type==='cell').findIndex(x=>x.id===l.parent);
      if (!l.text.trim()) throw Error('气泡文字为空');
      if (l.parent && parent<0) throw Error('气泡缺少所属分格');
      if (parent>=0) {
        const [x,y,r,b]=layers.find(x=>x.id===l.parent).box;
        const [l0,t,r0,b0]=l.box;
        if(l0<x-1e-7||t<y-1e-7||r0>r+1e-7||b0>b+1e-7) throw Error(`气泡超出第 ${parent+1} 格`);
      }
      const tail=['speech','quiet','shout','thought'].includes(l.kind) && l.tail!=='none';
      const caption=[words[l.kind],parent>=0 && `inside panel ${parent+1}`,l.speaker && `spoken by ${l.speaker}`,
        tail && `tail pointing down ${l.tail}`,l.vertical?'vertical columns read right to left':'horizontal lettering'].filter(Boolean).join(', ');
      return {label:'text',text:l.text,caption,box:l.box};
    });
  }
  function panelDoc(panel) {
    try {
      const {doc,prefix,suffix}=mossLayoutParts(panel?.prompt);
      if(!doc?.summary || !Array.isArray(doc.items)) return null;
      doc.summary.caption=prefix+(doc.summary.caption || '')+suffix;
      return doc;
    } catch { return null; }
  }
  function content(cell) {
    const p=cmFind(cell.ref), d=panelDoc(p);
    if (cell.desc.trim()) return cell.desc.trim();
    if (!d) return p?.prompt?.trim() || '';
    const parts=[d.summary?.caption,d.shot?.camera,d.shot?.composition,d.shot?.action];
    for (const item of d.items || []) {
      if (item.label!=='text' && !(item.label==='character' && item.bbox && !cell.detail)) parts.push(item.caption);
    }
    return parts.filter(Boolean).join(' ');
  }
  function compilePage(page,book) {
    checkSize(book);
    const cells=page.layers.filter(l=>l.type==='cell');
    if (!cells.length) throw Error('漫画页缺少分格');
    const items=[];
    const text=lettering(page.layers);
    const style={color:'Full color manga with ink contours and consistent cel shading',mono:'Monochrome manga in black ink with crisp white gutters and halftone shadows',line:'Clean manga line art on white paper'}[book.style];
    const summary={meta:['comic',cells.length>1?'multi_panel':'illustration'],canvas:cells.length>1?'multi_panel':'single',
      caption:[`${style}. ${cells.length} distinct panels, read ${book.rtl?'right to left':'left to right'} from top to bottom. Each panel contains its own scene within its edges.`,
        book.modelText && text.length?`Exactly ${text.length} lettering elements, matching the supplied text verbatim.`:'Pure pictorial storytelling, clean artwork, uninterrupted image areas.',page.scene].filter(Boolean).join(' ')};
    cells.forEach((c,i)=>{
      const bbox=checked(c,book,i);
      const desc=content(c);
      if (!desc) throw Error(`第 ${i+1} 格缺少画面描述`);
      const shape={rect:'rectangular ink frame',slant:'diagonally cut frame',circle:'oval inset',bleed:'borderless artwork'}[c.shape];
      const title=`Panel ${i+1}, ${position(c.box)}, ${shape}`;
      items.push({label:'object',caption:`${title}. ${c.detail?'Extreme close-up detail inset. ':''}${desc}`,bbox});
      // 复用已编译的多人分镜时，将独立人物框映射到该格内。局部插入格不附加整个人物。
      if (c.detail || c.desc.trim()) return;
      const p=cmFind(c.ref), doc=panelDoc(p);
      const [x,y,r,b]=c.box;
      for(const person of doc?.items || []) {
        if(person.label!=='character'||!person.bbox) continue;
        const sub=xy(person.bbox,cmCurrentSize()).map((v,j)=>j%2?y+clamp(v)*(b-y):x+clamp(v)*(r-x));
        items.push({label:'character',caption:`Panel ${i+1}. ${person.caption}`,bbox:checked({box:sub},book,i)});
      }
    });
    if(book.modelText) text.forEach(({box,...item},i)=>items.push({...item,bbox:checked({box},book,i)}));
    return JSON.stringify({summary,items,bbox_coord_space:'abs_centralized',bbox_format:'yxyx'});
  }

  // AI 只写格内可见内容。编号、形状、阅读顺序、台词与坐标由程序负责。
  async function describe(page,book,pageIndex) {
    const cells=page.layers.filter(l=>l.type==='cell');
    if(!cells.length) throw Error('漫画页缺少分格');
    const plans=cells.map((c,i)=>{
      const p=cmFind(c.ref);
      return {index:i+1,position:position(c.box),size:pixels(c.box,book),detail:c.detail,
        plan:p && cmPanelPlanText(p),characters:cmCharLines(p?.wear),previous:p && cmPrevStateOf(cmIdxOf(c.ref)),
        draft:c.desc || p?.prompt,dialogue:page.layers.filter(b=>b.parent===c.id).map(b=>[b.speaker,b.text])};
    });
    const role=`漫画分镜写词。按输入顺序为每一格写精简英文视觉描述，每格 2–4 句。只写画得出的定格瞬间。先交代主光方向与明暗，再写景别、裁切、人物稳定外观、姿态、视线、关键接触和局部环境。同一场景沿用相同外观、衣物状态、光源和道具位置。遵守分镜原有机位。小格优先近景或半身，主体占格约七至九成；远景用于交代环境。detail 格只写局部细节。多人按画面左右各自明确身份外观和动作，避免互换。画外、遮挡部分省略。用正向自然英文，禁质量词、权重、画师名、否定句和连续叙事。黑白或线稿用明度、网点和纹理区分，省去颜色词。编号、格框、坐标、文字与气泡交给程序，不写入描述。`;
    const tool={type:'function',function:{name:'finish',description:'按分格顺序提交英文描述',parameters:{
      type:'object',properties:{captions:{type:'array',items:{type:'string'}}},required:['captions']
    }}};
    const prev=book.pages[pageIndex-1]?.layers.filter(l=>l.type==='cell').at(-1);
    const parts=[`第 ${pageIndex+1} 页，${styles[book.style]}，${book.rtl?'右至左':'左至右'}。`,COMIC.outline,
      prev && content(prev) && '上一页末格（仅用于视觉连续性）：'+content(prev),page.scene,JSON.stringify(plans)];
    const res=await cmCallAiJob(()=>cmAttachCharRefs(cmHelperUser(parts)),'漫画页·分格写词',{
      role:'exec',owner:'layout',customFinish:true,sysBuilder:()=>cmHelperSystem(role),tools:[tool],ctxExtra:cmCtxExtra(),noReplay:true
    });
    const data=res.type==='finish'?res.data:cmExtractJsonText(res.text);
    if(!Array.isArray(data?.captions)||data.captions.length!==cells.length||data.captions.some(c=>typeof c!=='string'||!c.trim()))
      throw Error('分格描述数量或内容无效');
    cells.forEach((c,i)=>{ c.desc=data.captions[i].trim(); });
  }
  return {xy,yx,pixels,clamp,shapes,kinds,styles,looks,newLayer,castOf,checkSize,single,compileSingle,markDraft,rewrite,frames,cell,paginate,reflowBook,setBox,bubble,syncDialogue,lettering,content,compilePage,describe};
})();
