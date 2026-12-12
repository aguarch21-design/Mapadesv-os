/* =========================================================
   SISTEMA DE DESVÍOS — UPTU / División Transporte
   Visor público + editor para personas habilitadas
   ========================================================= */

/* ---------- 1. CONFIGURACIÓN — completar estas dos líneas ----------
   Se sacan de: Supabase → Settings → API
   La clave "anon public" es segura de publicar: los permisos
   están en la base (RLS), no en este archivo.                     */
const SUPABASE_URL  = 'https://vxwjxygjdirzxykefzaw.supabase.co';
const SUPABASE_ANON = 'sb_publishable_M7E5CM1w-VaSXQk9SegSEg_kASWuVEO';
/* ------------------------------------------------------------------ */

/* ---------- 2. ENVÍO DE CORREO (opcional) ----------
   Se completa después de instalar envio-correo-apps-script.gs:
   la URL que termina en /exec y la misma clave que pusiste ahí.
   Mientras estén vacíos, el botón Correo abre el cliente de correo
   como hasta ahora.                                              */
// MODO MANUAL: el botón Correo abre el correo con todo cargado.
// Cuando Informática habilite la publicación "Cualquier usuario" en Apps
// Script, alcanza con poner acá la URL de la implementación y vuelve a
// enviarse solo. La clave de abajo ya coincide con la del script.
const ENVIO_URL   = '';   // ej.: 'https://script.google.com/macros/s/AKfy.../exec'
const ENVIO_CLAVE = 'cachorromalvado';
/* ---------------------------------------------------------------- */

const REFRESCO_MS = 45000;

let sb = null, sesion = null, esEditor = false;
let desvios = [], seleccionado = null;
let modoSel = false;                      // modo "seleccionar varios para borrar"
let marcados = new Set();                 // ids marcados en modoSel
let modo = 'visor';                       // visor | editor
let ed = null;                            // desvío en edición
let baseCargada = false;
let cargaBasePromesa = null;
let mapa, capaDesvios, capaEdicion, capaParadas, renderer;
let herramienta = null;                   // recorrido | suspender | provisoria
const OSRM = 'https://router.project-osrm.org/nearest/v1/driving/';

// Devuelve el nombre de la calle sobre la que cae un punto.
// No modifica el trazado: solo consulta cómo se llama esa calle.
async function calleDelPunto(p){
  try{
    const ctrl = new AbortController();
    const t = setTimeout(function(){ ctrl.abort(); }, 6000);
    const r = await fetch(OSRM + p[1] + ',' + p[0] + '?number=1', {signal: ctrl.signal});
    clearTimeout(t);
    if(!r.ok) return null;
    const j = await r.json();
    const wp = (j.waypoints || [])[0];
    return (wp && wp.name && wp.name.length > 2) ? wp.name : null;
  }catch(err){ return null; }
}

// Escribe el recorrido con las calles del trazado.
// No pisa lo que la persona ya haya editado a mano.
function proponerRecorrido(sentido){
  const g = gAct();
  if(!g) return;
  const s = sentido || g.dibujando;
  const t = g.traz[s];
  const calles = t.calles.filter(function(c){ return c && c.length > 2; });
  if(calles.length && !t.tocado) t.texto = calles.join(', ') + '.';
  if(s === g.dibujando){
    const campo = $('edRecorrido');
    if(campo && !t.tocado) campo.value = t.texto;
  }
}

// Rehace el recorrido consultando la calle de cada punto marcado.
async function escribirCalles(){
  if(!ed || !trazActual().v.length){ aviso('Marcá primero el recorrido provisorio', 'err'); return; }
  const btn = $('btnCalles');
  btn.disabled = true; btn.textContent = 'Consultando…';
  const calles = [];
  for(const p of trazActual().v){
    const n = await calleDelPunto(p);
    if(n && calles[calles.length - 1] !== n) calles.push(n);
  }
  if(calles.length){
    const t = trazActual();
    t.calles = calles;
    t.texto = calles.join(', ') + '.';
    t.tocado = true;
    const campo = $('edRecorrido');
    campo.value = t.texto;
    campo.dataset.tocado = '1';
    aviso('Recorrido escrito con ' + calles.length + ' calles. Revisalo antes de publicar.', 'ok');
  }else{
    aviso('No se pudieron obtener los nombres de las calles', 'err');
  }
  btn.disabled = false; btn.textContent = 'Rehacer calles';
}


function recorridoPlano(){
  return ed ? trazActual().v.slice() : [];
}

const $ = id => document.getElementById(id);
const KX = 91300, KY = 110950;
const fnum = n => Number(n).toLocaleString('es-UY');


// Escapa el texto que se inserta como HTML (popups y tooltips del mapa).
function esc(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}

function aviso(msg, tipo){
  const el = $('aviso');
  el.textContent = msg;
  el.className = 'aviso ' + (tipo || '') + (msg ? ' on' : '');
  if(msg && tipo !== 'err') setTimeout(()=>{ if(el.textContent === msg) el.className = 'aviso'; }, 4000);
}

function hace(iso){
  if(!iso) return '';
  const min = Math.round((Date.now() - new Date(iso).getTime())/60000);
  if(min < 1) return 'recién';
  if(min < 60) return 'hace ' + min + ' min';
  const h = Math.round(min/60);
  if(h < 24) return 'hace ' + h + ' h';
  return 'hace ' + Math.round(h/24) + ' días';
}


/* ---------- fechas en formato uruguayo (dd/mm/aaaa hh:mm) ---------- */
function fechaAtexto(iso){
  if(!iso) return '';
  const d = new Date(iso);
  if(isNaN(d)) return '';
  const dd = String(d.getDate()).padStart(2,'0');
  const mm = String(d.getMonth()+1).padStart(2,'0');
  const hh = String(d.getHours()).padStart(2,'0');
  const mi = String(d.getMinutes()).padStart(2,'0');
  return dd + '/' + mm + '/' + d.getFullYear() + ' ' + hh + ':' + mi;
}

// Acepta 5/9, 5/9/26, 05/09/2026, con o sin hora, y separadores / - .
function textoAfecha(txt){
  const s = String(txt || '').trim();
  if(!s) return null;
  const m = s.match(/^(\d{1,2})[\/\-. ](\d{1,2})(?:[\/\-. ](\d{2,4}))?(?:[\s,]+(\d{1,2})[:.](\d{2}))?$/);
  if(!m) return undefined;                 // escrito mal
  const dia = +m[1], mes = +m[2];
  let anio = m[3] ? +m[3] : new Date().getFullYear();
  if(anio < 100) anio += 2000;
  const hora = m[4] ? +m[4] : 0, min = m[5] ? +m[5] : 0;
  if(dia < 1 || dia > 31 || mes < 1 || mes > 12 || hora > 23 || min > 59) return undefined;
  const d = new Date(anio, mes-1, dia, hora, min);
  if(isNaN(d) || d.getDate() !== dia || d.getMonth() !== mes-1) return undefined;
  return d.toISOString();
}

function fechaCorta(iso){
  if(!iso) return '';
  const d = new Date(iso);
  return String(d.getDate()).padStart(2,'0') + '/' + String(d.getMonth()+1).padStart(2,'0') +
    ' ' + String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
}


/* ================= MAPA DE FONDO ================= */
const PROVEEDORES = [
  {n:'MonteviMap · vías', wms:true,
   url:'https://montevideo.gub.uy/app/geoserver/mapstore-base/wms',
   opts:{layers:'mapstore-base:cb_v_sig_vias', format:'image/png', transparent:false,
         version:'1.1.1', attribution:'Intendencia de Montevideo'}},
  {n:'MonteviMap · vías (alternativa)', wms:true,
   url:'https://montevideo.gub.uy/app/geoserver/wms',
   opts:{layers:'mapstore-base:cb_v_sig_vias', format:'image/png', transparent:false,
         version:'1.1.1', attribution:'Intendencia de Montevideo'}},
  {n:'Esri', u:'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
   a:'&copy; Esri', max:19},
  {n:'Esri satelital', u:'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
   a:'&copy; Esri', max:19},
  {n:'Carto (claro)', u:'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png',
   a:'&copy; OpenStreetMap, &copy; CARTO', max:20},
  {n:'OpenStreetMap', u:'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
   a:'&copy; OpenStreetMap', max:19},
  {n:'Sin fondo', u:'', a:'', max:19}
];
let capaFondo = null;

function fondoGuardado(){
  try{
    const g = localStorage.getItem('desvios_fondo_v2');
    const i = g === null ? 0 : parseInt(g, 10);
    return (i >= 0 && i < PROVEEDORES.length) ? i : 0;
  }catch(e){ return 0; }
}

function ponerFondo(i){
  if(capaFondo){ mapa.removeLayer(capaFondo); capaFondo = null; }
  try{ localStorage.setItem('desvios_fondo_v2', String(i)); }catch(e){}
  const p = PROVEEDORES[i] || PROVEEDORES[0];
  if(p.wms) capaFondo = L.tileLayer.wms(p.url, p.opts);
  else if(p.u) capaFondo = L.tileLayer(p.u, {maxZoom:p.max, attribution:p.a});
  else return;
  capaFondo.addTo(mapa);
  if(capaFondo.bringToBack) capaFondo.bringToBack();
}

// control propio sobre el mapa, para no ocupar lugar en el panel
function armarSelectorFondo(){
  const ctl = L.control({position:'topleft'});
  ctl.onAdd = function(){
    const div = L.DomUtil.create('div', 'ctlFondo');
    let html = '<select id="selFondo" title="Mapa de fondo">';
    PROVEEDORES.forEach(function(p, i){ html += '<option value="' + i + '">' + p.n + '</option>'; });
    html += '</select><label><input type="checkbox" id="verCalles" checked> calles</label>';
    div.innerHTML = html;
    L.DomEvent.disableClickPropagation(div);
    return div;
  };
  ctl.addTo(mapa);
  const sel = document.getElementById('selFondo');
  sel.value = String(fondoGuardado());
  sel.onchange = function(){ ponerFondo(parseInt(sel.value, 10)); };
  const chk = document.getElementById('verCalles');
  try{ if(localStorage.getItem('desvios_calles') === '0'){ chk.checked = false; callesOn = false; } }catch(e){}
  chk.onchange = function(){
    callesOn = chk.checked;
    try{ localStorage.setItem('desvios_calles', callesOn ? '1' : '0'); }catch(e){}
    dibujarNombresCalles();
  };
  mapa.on('moveend zoomend', pedirDibujoCalles);
  dibujarNombresCalles();
}

/* ================= NOMBRES DE CALLES (datos propios, sin red) ================= */
let capaCalles = null, callesOn = true, tempCalles = null;

function pedirDibujoCalles(){
  clearTimeout(tempCalles);
  tempCalles = setTimeout(dibujarNombresCalles, 90);
}

let callesPedidas = false;
// Los nombres de calles pesan ~700 KB: se descargan recién cuando se necesitan
// (al acercarse), para que el visor abra liviano en el celular.
function asegurarCalles(){
  if(typeof CALLES !== 'undefined' || callesPedidas) return;
  callesPedidas = true;
  const s = document.createElement('script');
  s.src = 'datos/calles.js';
  s.onload = function(){ dibujarNombresCalles(); const q = $('calle'); if(q && q.value.trim()) buscarPorCalle(q.value); };
  s.onerror = function(){
    aviso('No se encontró datos/calles.js: los nombres de calles no se van a mostrar.', 'err');
  };
  document.head.appendChild(s);
}

function dibujarNombresCalles(){
  if(!callesOn){ if(capaCalles){ capaCalles.remove(); capaCalles = null; } return; }
  const z = mapa.getZoom();
  if(z >= 14) asegurarCalles();
  if(typeof CALLES === 'undefined') return;
  if(!capaCalles){ capaCalles = L.layerGroup().addTo(mapa); }
  capaCalles.clearLayers();
  if(z < 14) return;
  const minLargo = z >= 17 ? 0 : (z >= 16 ? 400 : (z >= 15 ? 1200 : 3000));
  const verFlechas = z >= 16;
  const b = mapa.getBounds().pad(0.08);
  const cand = [];
  for(const c of CALLES){
    if(c[4] < minLargo) continue;
    if(!b.contains([c[1], c[2]])) continue;
    cand.push(c);
    if(cand.length > 1500) break;
  }
  cand.sort(function(a, b2){ return b2[4] - a[4]; });
  const puestas = [];
  const MAX = 110, SEP = 240;
  for(const c of cand){
    const p = mapa.latLngToContainerPoint([c[1], c[2]]);
    const nom = CALLES_N[c[0]];
    const ancho = Math.max(28, nom.length * 5.4) + (verFlechas && c[5] != null ? 14 : 0);
    const radio = ancho / 2 + 5;
    let choca = false;
    for(const q of puestas){
      const dx = q.x - p.x, dy = q.y - p.y;
      if(q.nom === c[0]){ if(dx*dx + dy*dy < SEP*SEP){ choca = true; break; } }
      else if(Math.abs(dy) < 13 && Math.abs(dx) < q.radio + radio){ choca = true; break; }
    }
    if(choca) continue;
    puestas.push({x:p.x, y:p.y, radio:radio, nom:c[0]});
    const flecha = (verFlechas && c[5] != null)
      ? '<i style="transform:rotate(' + c[5] + 'deg)">\u2192</i>' : '';
    capaCalles.addLayer(L.marker([c[1], c[2]], {interactive:false, icon: L.divIcon({
      className:'etqCalle',
      html:'<span style="transform:rotate(' + c[3] + 'deg)">' + nom + flecha + '</span>',
      iconSize:[0,0]
    })}));
    if(puestas.length >= MAX) break;
  }
}

/* ================= MAPA ================= */
function iniciarMapa(){
  mapa = L.map('map', {preferCanvas:true, zoomControl:true}).setView([-34.87,-56.17], 12);
  ponerFondo(fondoGuardado());
  armarSelectorFondo();
  renderer = L.canvas({padding:.4});
  capaDesvios = L.layerGroup().addTo(mapa);
  capaEdicion = L.layerGroup().addTo(mapa);
  capaParadas = L.layerGroup();
  mapa.on('click', clicMapa);
  let zAnt = mapa.getZoom();
  mapa.on('zoomend', function(){ const z = mapa.getZoom();
    if((z >= 15) !== (zAnt >= 15) && modo !== 'editor' && !EXP) dibujarDesvios(); zAnt = z; });
}

/* ================= VISOR ================= */
// Ver los desvíos activos no requiere cuenta (así cualquiera en la oficina,
// o en la calle, puede consultarlos con el link). Cargar, editar o borrar
// sigue necesitando ingresar con la cuenta de UPTU (lo controla esEditor,
// más los permisos del lado de la base de datos).
async function cargarDesvios(){
  if(!sb) return;
  try{
    let q = sb.from('desvios').select('*').order('actualizado_en', {ascending:false});
    if(!esEditor) q = q.eq('estado','activo');
    const { data, error } = await q;
    if(error) throw error;
    desvios = data || [];
    pintarLista();
    dibujarDesvios();
    refrescarExpediente();
    $('sello').textContent = 'Actualizado ' + hace(new Date().toISOString());
  }catch(err){
    aviso('No se pudieron cargar los desvíos: ' + err.message, 'err');
  }
}

function activos(){ return desvios.filter(d => d.estado === 'activo'); }

// Sin tildes y en minúsculas, para que "garzon" encuentre "Garzón".
function normalizarBusqueda(s){
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function coincideBusqueda(d, q){
  if(!q) return true;
  const ls = (d.lineas && d.lineas.length) ? d.lineas : [d.linea];
  const texto = normalizarBusqueda(
    [d.titulo, d.motivo, d.principal, d.entre, d.observaciones, (ls || []).join(' ')]
      .filter(Boolean).join(' ')
  );
  return texto.indexOf(q) >= 0;
}

function pintarLista(){
  const cont = $('lista');
  cont.innerHTML = '';
  const base = esEditor ? desvios : activos();
  const q = normalizarBusqueda(($('buscador') ? $('buscador').value : '').trim());
  const lista = q ? base.filter(d => coincideBusqueda(d, q)) : base;
  if(!lista.length){
    cont.innerHTML = '<div class="vacio">' + (q
      ? 'No hay desvíos que coincidan con la búsqueda.'
      : 'No hay desvíos ' + (esEditor ? 'cargados' : 'activos en este momento') + '.') + '</div>';
    $('resumenTop').textContent = esEditor ? 'Sin desvíos' : 'Sin desvíos activos';
    return;
  }
  $('resumenTop').textContent = activos().length + (activos().length === 1 ? ' desvío activo' : ' desvíos activos') +
    (q ? ' · ' + lista.length + ' encontrado' + (lista.length === 1 ? '' : 's') : '');
  for(const d of lista){
    const el = document.createElement('button');
    el.className = 'card' + (seleccionado && seleccionado.id === d.id ? ' sel' : '') +
      (marcados.has(d.id) ? ' marcada' : '') + ' e-' + d.estado;
    const susp = (d.paradas_suspendidas || []).length;
    const prov = (d.paradas_provisorias || []).length;
    el.innerHTML =
      '<div class="ctop"><span class="cb"></span><span class="lin"></span><span class="est"></span></div>' +
      '<div class="tit"></div>' +
      '<div class="meta"></div>' +
      '<div class="pie"></div>';
    const ls = (d.lineas && d.lineas.length) ? d.lineas : [d.linea];
    const chip = el.querySelector('.lin');
    chip.textContent = ls.length > 3
      ? ls.slice(0,3).join(' · ') + ' +' + (ls.length - 3)
      : ls.join(' · ');
    chip.title = (ls.length === 1 ? 'Línea afectada: ' : 'Líneas afectadas: ') + ls.join(', ');
    const vig = expEstadoVigencia(d);
    el.querySelector('.est').textContent = vig.t;
    el.querySelector('.est').className = 'est expEstado ' + vig.c;
    el.querySelector('.tit').textContent = d.titulo;
    el.querySelector('.meta').textContent =
      [d.motivo, susp ? susp + ' parada' + (susp===1?'':'s') + ' suspendida' + (susp===1?'':'s') : '',
       prov ? prov + ' provisoria' + (prov===1?'':'s') : ''].filter(Boolean).join(' · ');
    el.querySelector('.pie').textContent =
      (d.desde ? 'Desde ' + fechaCorta(d.desde) : '') +
      (d.hasta ? ' · hasta ' + fechaCorta(d.hasta) : '') +
      (d.actualizado_por ? '  |  ' + d.actualizado_por.split('@')[0] + ' · ' + hace(d.actualizado_en) : '');
    el.onclick = ()=> modoSel ? alternarMarca(d.id) : seleccionar(d);
    cont.appendChild(el);
  }
}

/* ---- selección múltiple, para borrar varios desvíos juntos ---- */
function entrarModoSel(){
  if(!esEditor) return;
  modoSel = true;
  marcados.clear();
  document.body.classList.add('modoSel');
  $('btnSeleccionar').textContent = 'Cancelar';
  actualizarBarraSel();
  pintarLista();
}

function salirModoSel(){
  modoSel = false;
  marcados.clear();
  document.body.classList.remove('modoSel');
  $('btnSeleccionar').textContent = 'Seleccionar';
  pintarLista();
}

function alternarMarca(id){
  if(marcados.has(id)) marcados.delete(id); else marcados.add(id);
  actualizarBarraSel();
  pintarLista();
}

function actualizarBarraSel(){
  const n = marcados.size;
  $('nSelCont').textContent = n + (n === 1 ? ' seleccionado' : ' seleccionados');
  $('btnBorrarSel').disabled = !n;
}

async function borrarSeleccionados(){
  const ids = Array.from(marcados);
  if(!ids.length) return;
  if(!confirm('¿Eliminar ' + ids.length + ' desvío' + (ids.length===1?'':'s') +
    ' definitivamente? Esta acción no se puede deshacer.')) return;
  const { error } = await sb.from('desvios').delete().in('id', ids);
  if(error){ aviso('No se pudo eliminar: ' + error.message, 'err'); return; }
  aviso(ids.length + ' desvío' + (ids.length===1?'':'s') + ' eliminado' + (ids.length===1?'':'s'), 'ok');
  salirModoSel();
  await cargarDesvios();
}

function seleccionar(d){
  // al elegir un desvío se abre su expediente (encabezado, alteraciones, mapa y ficha)
  if(typeof abrirExpediente === 'function'){ abrirExpediente(d); return; }
  seleccionado = d;
  pintarLista();
  dibujarDesvios();
  const pts = [];
  (d.recorrido || []).forEach(p => pts.push(p));
  ((d.resumen && d.resumen.paradas_suspendidas) || []).forEach(p => pts.push([p.lat, p.lon]));
  (d.paradas_provisorias || []).forEach(p => pts.push([p.lat, p.lon]));
  if(pts.length) mapa.fitBounds(L.latLngBounds(pts), {padding:[40,40]});
  if(window.innerWidth <= 820) $('map').scrollIntoView({behavior:'smooth', block:'nearest'});
}

function dibujarDesvios(){
  capaDesvios.clearLayers();
  if(modo === 'editor') return;   // editando: el mapa muestra solo la propuesta en curso
  if(EXP) return;                 // con un expediente abierto, el mapa es el del expediente
  pintarCapasGeneral();
  asegurarLeyenda();
  const lista = esEditor ? desvios : activos();
  const conFlechas = mapa.getZoom() >= 15;
  for(const d of lista){
    const op = d.estado === 'activo' ? 1 : .45;
    const grupos = expGruposGuardados(d);
    // zona del desvío: lo dibujado más las paradas
    const pts = [];
    for(const g of grupos){
      for(const s of ['A','B']) for(const p of ((g.traz && g.traz[s] && g.traz[s].v) || [])) pts.push(p);
      for(const p of (g.paradas_suspendidas || [])) if(p.lat != null) pts.push([p.lat, p.lon]);
    }
    for(const p of (d.paradas_provisorias || [])) if(p.lat != null) pts.push([p.lat, p.lon]);
    if(!pts.length) continue;
    const zona = L.latLngBounds(pts).pad(.6);
    const abrir = function(){ seleccionar(d); };
    const ls = (d.lineas && d.lineas.length) ? d.lineas : [d.linea];
    const rotulo = '<b>' + esc(d.titulo || '') + '</b><br>' + (ls.length === 1 ? 'Línea ' : 'Líneas ') + esc(ls.join(', ')) +
      '<br><span style="color:#5b6474">Tocá para ver el expediente</span>';
    // recorrido habitual, solo alrededor del desvío (no la línea entera)
    if(EXP_CAPAS.habitual){
      const origs = (d.resumen && d.resumen.recorridos_originales) ||
                    ((d.resumen && d.resumen.recorrido_original) ? [d.resumen.recorrido_original] : []);
      for(const orig of origs){
        let tramo = [];
        const cortar = function(){ if(tramo.length > 1) capaDesvios.addLayer(L.polyline(tramo,
          {color: EXP_GRIS, weight: 4, opacity: .5 * op, interactive: false, renderer: renderer})); tramo = []; };
        for(let k = 0; k < orig.length; k++){
          const dentro = zona.contains(orig[k]) || (k && zona.contains(orig[k-1])) || (k < orig.length-1 && zona.contains(orig[k+1]));
          if(dentro) tramo.push(orig[k]); else cortar();
        }
        cortar();
      }
    }
    // recorridos alternativos en rojo
    let obs = null;
    for(const g of grupos) for(const s of ['A','B']){
      const v = (g.traz && g.traz[s] && g.traz[s].v) || [];
      if(v.length < 2) continue;
      if(!obs) obs = [(v[0][0] + v[v.length-1][0]) / 2, (v[0][1] + v[v.length-1][1]) / 2];
      capaDesvios.addLayer(L.polyline(v, {color: '#fff', weight: 9, opacity: .9 * op, interactive: false}));
      capaDesvios.addLayer(L.polyline(v, {color: EXP_ROJO, weight: 5, opacity: op}).bindTooltip(rotulo, {sticky: true}).on('click', abrir));
      if(conFlechas) for(const f of expFlechas(v))
        capaDesvios.addLayer(L.marker(f.ll, {interactive: false, icon: L.divIcon({className: 'expFlecha',
          html: '<i style="transform:rotate(' + f.ang.toFixed(0) + 'deg)">➤</i>', iconSize: [14, 14], iconAnchor: [7, 7]})}));
    }
    const susp = (d.resumen && d.resumen.paradas_suspendidas) || [];
    if(!obs && susp.length) obs = [susp[0].lat, susp[0].lon];
    if(obs) capaDesvios.addLayer(L.marker(obs, {zIndexOffset: 500, opacity: op, icon: L.divIcon({className: 'expIcoObs',
      html: '<span>⛔</span>', iconSize: [26, 26], iconAnchor: [13, 13]})}).bindTooltip(rotulo).on('click', abrir));
    if(EXP_CAPAS.supr) for(const p of susp){
      if(p.lat == null) continue;
      capaDesvios.addLayer(L.marker([p.lat, p.lon], {zIndexOffset: 800, opacity: op, icon: L.divIcon({className: 'expIcoSupr',
        html: '<span>✕</span>', iconSize: [20, 20], iconAnchor: [10, 10]})})
        .bindPopup('<b>Parada suprimida ' + esc(String(p.cod || '')) + '</b><br>' + esc(p.nombre || '') +
          '<br><a href="#" class="verExp">Ver expediente: ' + esc(d.titulo || '') + '</a>')
        .on('popupopen', function(e){ const a = e.popup.getElement().querySelector('.verExp');
          if(a) a.onclick = function(ev){ ev.preventDefault(); mapa.closePopup(); abrir(); }; }));
    }
    if(EXP_CAPAS.prov) for(const p of d.paradas_provisorias || []){
      if(p.lat == null) continue;
      capaDesvios.addLayer(L.marker([p.lat, p.lon], {zIndexOffset: 900, opacity: op, icon: L.divIcon({className: 'expIcoProv',
        html: '<span>P</span>', iconSize: [20, 20], iconAnchor: [10, 10]})})
        .bindPopup('<b>Parada provisoria</b><br>' + esc(p.nombre || 'sin descripción')));
    }
  }
}

// Barra de capas del mapa general (sin expediente abierto)
function pintarCapasGeneral(){
  const capas = $('expCapas');
  if(!capas) return;
  capas.innerHTML = '';
  const n = activos().length;
  capas.appendChild(expEl('span', 'expGeneral', 'Mapa general · ' + n + (n === 1 ? ' desvío activo' : ' desvíos activos') + ' · tocá uno para ver su expediente'));
  [['habitual','Recorridos habituales'], ['supr','Paradas suprimidas'], ['prov','Paradas provisorias']]
  .forEach(function(par){
    const b = expEl('button', 'expCapa c-' + par[0], par[1]);
    b.setAttribute('aria-pressed', EXP_CAPAS[par[0]] ? 'true' : 'false');
    b.onclick = function(){ EXP_CAPAS[par[0]] = !EXP_CAPAS[par[0]]; dibujarDesvios(); };
    capas.appendChild(b);
  });
}


/* ================= COMUNICACIÓN: TEXTO, PDF Y CORREO ================= */
let DESTINATARIOS = [];
async function cargarDestinatarios(){
  if(!sb || !esEditor) return;
  try{
    const { data } = await sb.from('destinatarios').select('email,nombre,activo');
    DESTINATARIOS = (data || []).filter(function(d){ return d.activo !== false; });
  }catch(err){ DESTINATARIOS = []; }
}

function fechaLarga(iso){
  if(!iso) return '';
  const d = new Date(iso);
  const dias = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'];
  return dias[d.getDay()] + ' ' + String(d.getDate()).padStart(2,'0') + '/' +
    String(d.getMonth()+1).padStart(2,'0') + '/' + d.getFullYear() + ' ' +
    String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
}

function textoDesvio(d){
  const fmt = function(iso){
    if(!iso) return '';
    const f = new Date(iso);
    return String(f.getDate()).padStart(2,'0') + '/' + String(f.getMonth()+1).padStart(2,'0') +
      '/' + f.getFullYear() + ' ' + String(f.getHours()).padStart(2,'0') + ':' +
      String(f.getMinutes()).padStart(2,'0');
  };
  let fecha = d.desde ? fmt(d.desde) : 'a confirmar';
  if(d.hasta) fecha += ' a ' + fmt(d.hasta);
  else if(d.desde) fecha += ' — hasta nuevo aviso';
  const L = [];
  L.push('DESVÍO');
  L.push('');
  L.push('Principal: ' + (d.principal || ''));
  L.push('Entre: ' + (d.entre || ''));
  L.push('Fecha: ' + fecha);
  L.push('Motivo: ' + (d.motivo || ''));
  for(const b of bloquesComunicado(d)){
    if(b.rotulo) L.push('— ' + b.rotulo + ' —');
    L.push('Línea: ' + b.linea);
    L.push('Recorrido: ' + b.recorrido);
    L.push('Paradas Suspendidas: ' + b.suspendidas);
    L.push('Parada Provisoria: ' + b.provisorias);
  }
  L.push('Observaciones: ' + (d.observaciones || ''));
  L.push('');
  L.push('Saludos cordiales,');
  L.push('U. P. T. U.');
  return L.join('\n');
}


// "151, 195 (ambos sentidos)" o "151 (sentido a Portones)"
function textoLineasCon(ls, rec){
  const porLinea = {};
  for(const r of rec){
    if(!porLinea[r.linea]) porLinea[r.linea] = [];
    porLinea[r.linea].push(r);
  }
  let ambos = false, destinos = [];
  for(const k in porLinea){
    const s = {};
    for(const r of porLinea[k]) s[r.sentido] = r.destino;
    const claves = Object.keys(s);
    if(claves.length > 1) ambos = true;
    else destinos.push(s[claves[0]]);
  }
  if(!rec.length) return ls.join(', ');
  if(ambos) return ls.join(', ') + ' (ambos sentidos)';
  const unicos = destinos.filter(function(x,i,a2){ return x && a2.indexOf(x) === i; });
  if(unicos.length === 1) return ls.join(', ') + ' (sentido a ' + unicos[0] + ')';
  return ls.join(', ') + ' (un solo sentido)';
}

function textoLineas(d, ls){
  return textoLineasCon(ls, (d.resumen && d.resumen.recorridos) || []);
}

function conPunto(x){ x = String(x || '').trim(); return /[.]$/.test(x) ? x : x + '.'; }
// El recorrido puede venir con un trazado por sentido
function textoRecorridoCon(t){
  if(!t) return '';
  if(t.A && t.B && t.A.texto && t.B.texto &&
     t.A.v && t.B.v && t.A.v.length > 1 && t.B.v.length > 1)
    return conPunto((t.A.etiqueta || 'Ida') + ': ' + t.A.texto) + ' ' + conPunto((t.B.etiqueta || 'Vuelta') + ': ' + t.B.texto);
  const cual = (t.A && t.A.v && t.A.v.length > 1) ? t.A : t.B;
  if(!cual || !cual.texto) return '';
  // un solo sentido: se aclara hacia dónde, si se sabe
  return (cual.etiqueta && /^Hacia /.test(cual.etiqueta)) ? conPunto(cual.etiqueta + ': ' + cual.texto) : cual.texto;
}

function textoRecorrido(d){
  const t = (d.resumen && d.resumen.traz) || null;
  if(t) return textoRecorridoCon(t);
  return d.recorrido_texto || '';
}

// Arma, por grupo, los cuatro campos del comunicado (Línea, Recorrido,
// Paradas Suspendidas, Parada Provisoria). Con un solo grupo —el caso más
// común, y todo lo guardado antes de que existieran los grupos— da un único
// bloque, igual que siempre. Con varios, uno por grupo: cada línea muestra
// su propio recorrido y sus propias paradas.
function bloquesComunicado(d){
  const rg = (d.resumen && d.resumen.grupos) || null;
  if(rg && rg.length > 1){
    return rg.map(function(g, i){
      const ls = (g.lineas && g.lineas.length) ? g.lineas : [];
      const susp = g.paradas_suspendidas || [];
      const prov = g.provisorias || [];
      return {
        rotulo: 'Grupo ' + (i+1) + (ls.length ? ': ' + ls.join(', ') : ''),
        rotuloCorto: 'Grupo ' + (i+1),
        linea: textoLineasCon(ls, g.recorridos || []),
        recorrido: textoRecorridoCon(g.traz),
        suspendidas: susp.length
          ? susp.map(function(p){ return p.cod + ' ' + (p.nombre || ''); }).join(' / ')
          : 'No se suspenden paradas.',
        provisorias: prov.length
          ? prov.map(function(p){ return p.nombre || 'sin referencia'; }).join(' / ')
          : 'No se habilitan paradas provisorias.'
      };
    });
  }
  const ls = (d.lineas && d.lineas.length) ? d.lineas : [d.linea];
  const susp = (d.resumen && d.resumen.paradas_suspendidas) || [];
  const prov = d.paradas_provisorias || [];
  return [{
    rotulo: null,
    linea: textoLineas(d, ls),
    recorrido: textoRecorrido(d),
    suspendidas: susp.length
      ? susp.map(function(p){ return p.cod + ' ' + (p.nombre || ''); }).join(' / ')
      : 'No se suspenden paradas.',
    provisorias: prov.length
      ? prov.map(function(p){ return p.nombre || 'sin referencia'; }).join(' / ')
      : 'No se habilitan paradas provisorias.'
  }];
}

// Convierte un texto libre (p.ej. un nombre de calle) en algo apto para
// nombre de archivo: sin tildes, sin espacios ni símbolos.
function slugArchivo(s){
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function nombrePDF(d){
  const calle = slugArchivo(d.principal);
  if(calle) return 'desvio-' + calle + '.pdf';
  const ls = (d.lineas && d.lineas.length) ? d.lineas : [d.linea];
  return 'desvio-lineas-' + ls.join('-') + '.pdf';
}

function generarPDF(d, devolver){
  if(!window.jspdf){ aviso('No se pudo cargar el generador de PDF', 'err'); return; }
  const doc = new window.jspdf.jsPDF({unit:'mm', format:'a4'});
  const M = 16, W = 210 - M*2, DER = 210 - M;
  const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio',
                 'agosto','setiembre','octubre','noviembre','diciembre'];
  const gris = function(){ doc.setTextColor(90,90,90); };
  const negro = function(){ doc.setTextColor(0,0,0); };

  function encabezado(){
    doc.setDrawColor(0,0,0); doc.setLineWidth(0.4);
    // logo institucional
    if(typeof D_LOGO_IM !== 'undefined'){
      const alto = 11, ancho = alto * (typeof D_LOGO_PROP !== 'undefined' ? D_LOGO_PROP : 3.58);
      doc.addImage(D_LOGO_IM, 'PNG', M, 10, ancho, alto);
    }else{
      negro(); doc.setFont('helvetica','bold'); doc.setFontSize(10);
      doc.text('Intendencia de Montevideo', M, 18);
    }
    doc.setFont('helvetica','normal'); doc.setFontSize(8.5); gris();
    doc.text('www.montevideo.gub.uy', DER, 18, {align:'right'});
    negro();
    doc.line(M, 27, DER, 27);
    doc.setFont('helvetica','bold'); doc.setFontSize(9.5);
    doc.text('Departamento de Movilidad', M, 33);
    doc.text('DIVISIÓN TRANSPORTE', M, 37.6);
    doc.setFont('helvetica','normal'); doc.setFontSize(9);
    doc.text('Unidad De Programación del Transporte Urbano.', M, 42.2);
    doc.line(M, 45.5, DER, 45.5);
  }

  function pie(){
    doc.setLineWidth(0.4); doc.setDrawColor(0,0,0);
    doc.line(M, 276, DER, 276);
    doc.setFont('helvetica','normal'); doc.setFontSize(8); negro();
    doc.text('Edificio Anexo Soriano 1426. Piso 5 CP. 11200. Montevideo, Uruguay', M, 281);
    doc.text('Tel: (598 2 ) 1950 8702/8712   stc@imm.gub.uy', M, 285);
  }

  encabezado();

  const hoy = new Date(d.actualizado_en || Date.now());
  doc.setFont('helvetica','normal'); doc.setFontSize(10.5);
  doc.text('Montevideo, ' + hoy.getDate() + ' de ' + MESES[hoy.getMonth()] +
           ' de ' + hoy.getFullYear() + '.-', DER, 53, {align:'right'});

  // título
  doc.setLineWidth(0.4);
  doc.rect(M, 57, W, 8);
  doc.setFont('helvetica','bold'); doc.setFontSize(11);
  doc.text('DESVÍO', 105, 62.4, {align:'center'});
  const finTitulo = 65;

  // ---- tabla de items ----
  const fmt = function(iso){
    if(!iso) return '';
    const f = new Date(iso);
    return String(f.getDate()).padStart(2,'0') + '/' + String(f.getMonth()+1).padStart(2,'0') +
      '/' + f.getFullYear() + ' ' + String(f.getHours()).padStart(2,'0') + ':' +
      String(f.getMinutes()).padStart(2,'0');
  };
  let fecha = d.desde ? fmt(d.desde) : 'a confirmar';
  if(d.hasta) fecha += ' a ' + fmt(d.hasta);
  else if(d.desde) fecha += ' — hasta nuevo aviso';

  const items = [
    ['Principal', d.principal || ''],
    ['Entre', d.entre || ''],
    ['Fecha', fecha],
    ['Motivo', d.motivo || '']
  ];
  const bloques = bloquesComunicado(d);
  for(const b of bloques){
    const suf = b.rotuloCorto ? ' (' + b.rotuloCorto + ')' : '';
    items.push(['Línea' + suf, b.linea]);
    items.push(['Recorrido' + suf, b.recorrido]);
    items.push(['Paradas Suspendidas' + suf, b.suspendidas]);
    items.push(['Parada Provisoria' + suf, b.provisorias]);
  }
  items.push(['Observaciones', d.observaciones || '']);

  const X0 = M + 4, ANCHO = W - 8, COL = 52, PADX = 2.2, INTER = 4.6;
  let y = finTitulo + 4;
  const marcoY = y;
  doc.setLineWidth(0.3);
  doc.setFontSize(9.5);

  for(const it of items){
    doc.setFont('helvetica','normal');
    const lineas = doc.splitTextToSize(String(it[1]), ANCHO - COL - PADX*2);
    const alto = Math.max(9, lineas.length * INTER + 4);
    if(y + alto > 250){ pie(); doc.addPage(); encabezado(); y = 52; }
    doc.rect(X0, y, COL, alto);
    doc.rect(X0 + COL, y, ANCHO - COL, alto);
    doc.text(it[0], X0 + PADX, y + 5.8);
    let ty = y + 5.8;
    for(const t of lineas){ doc.text(t, X0 + COL + PADX, ty); ty += INTER; }
    y += alto;
  }

  // caja libre debajo de la tabla, como en el formulario
  const altoLibre = 26;
  doc.rect(X0, y, ANCHO, altoLibre);
  y += altoLibre;

  // marco exterior de todo el bloque
  doc.setLineWidth(0.4);
  doc.rect(M, marcoY - 3, W, (y - marcoY) + 6);
  y += 10;

  doc.setFont('helvetica','normal'); doc.setFontSize(10.5);
  doc.text('Saludos cordiales,', M + 4, y);
  y += 18;
  doc.setFont('helvetica','bold'); doc.setFontSize(22);
  doc.text('U. P. T. U.', 105, y, {align:'center'});

  pie();
  if(devolver) return doc.output('datauristring').split(',')[1];
  doc.save(nombrePDF(d));
  return true;
}

function enviarPorCorreo(d){
  if(!DESTINATARIOS.length){
    aviso('No hay casillas cargadas. Agregalas en la tabla destinatarios de Supabase.', 'err');
    return;
  }
  elegirCasillas(d);
}

function abrirCliente(d, para){
  const ls = (d.lineas && d.lineas.length) ? d.lineas : [d.linea];
  const asunto = 'Desvío ' + (ls.length === 1 ? 'línea ' : 'líneas ') + ls.join(', ') + ' — ' + (d.titulo || '');
  const cuerpo = textoDesvio(d);
  const url = 'mailto:' + encodeURIComponent(para.join(',')) +
    '?subject=' + encodeURIComponent(asunto) + '&body=' + encodeURIComponent(cuerpo);
  if(url.length > 1900){
    if(navigator.clipboard) navigator.clipboard.writeText(cuerpo);
    aviso('El texto es largo: quedó copiado al portapapeles para pegarlo en el correo.', 'ok');
    window.open('mailto:' + encodeURIComponent(para.join(',')) + '?subject=' + encodeURIComponent(asunto), '_blank');
    return;
  }
  window.location.href = url;
}

// Lista de casillas con tilde, para elegir a quiénes se comunica este desvío.
function elegirCasillas(d){
  const cont = $('envioLista');
  cont.innerHTML = '';
  for(const dest of DESTINATARIOS){
    const id = 'dest_' + dest.email.replace(/[^a-z0-9]/gi, '');
    const fila = document.createElement('label');
    fila.className = 'tgl';
    fila.innerHTML = '<input type="checkbox" checked><span></span>';
    fila.querySelector('input').value = dest.email;
    fila.querySelector('input').id = id;
    fila.querySelector('span').textContent = (dest.nombre ? dest.nombre + ' — ' : '') + dest.email;
    cont.appendChild(fila);
  }
  $('envioTitulo').textContent = 'Enviar comunicación';
  $('envioNota').textContent = (ENVIO_URL && ENVIO_CLAVE)
    ? 'Se envía el texto del desvío con el PDF adjunto. Elegí a qué casillas:'
    : 'Se abrirá tu correo con el texto y las casillas ya cargadas, para que lo revises y lo envíes. El PDF se adjunta a mano (botón PDF). Elegí a qué casillas:';
  $('envio').classList.add('on');
  $('envio').dataset.desvio = d.id || '';
  window.__envioDesvio = d;
}

async function confirmarEnvio(){
  const d = window.__envioDesvio;
  if(!d) return;
  const para = Array.prototype.slice.call($('envioLista').querySelectorAll('input:checked'))
    .map(function(i){ return i.value; });
  if(!para.length){ aviso('Elegí al menos una casilla', 'err'); return; }
  $('envio').classList.remove('on');

  // Sin envío automático configurado: se abre el correo con todo cargado.
  if(!ENVIO_URL || !ENVIO_CLAVE){
    abrirCliente(d, para);
    aviso('Se abrió el correo con el texto y las casillas. Acordate de adjuntar el PDF con el botón de al lado.', 'ok');
    return;
  }

  const ls = (d.lineas && d.lineas.length) ? d.lineas : [d.linea];
  const asunto = 'Desvío ' + (ls.length === 1 ? 'línea ' : 'líneas ') + ls.join(', ') + ' — ' + (d.titulo || '');
  const cuerpo = textoDesvio(d);

  const btn = $('btnCorreo');
  btn.disabled = true; btn.textContent = 'Enviando…';
  const pdf = generarPDF(d, true);
  const cuerpoPedido = JSON.stringify({clave: ENVIO_CLAVE, para: para, asunto: asunto,
    cuerpo: cuerpo, pdf: pdf, nombrePdf: nombrePDF(d), quien: (sesion && sesion.user.email) || ''});

  try{
    const r = await fetch(ENVIO_URL, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: cuerpoPedido
    });
    const j = await r.json();
    if(j.ok) aviso('Comunicación enviada a ' + j.enviados + (j.enviados === 1 ? ' casilla' : ' casillas'), 'ok');
    else aviso('No se pudo enviar: ' + (j.error || 'error desconocido'), 'err');
  }catch(err){
    // Google no permite al navegador leer su respuesta: se reenvía sin esperarla.
    try{
      await fetch(ENVIO_URL, {
        method: 'POST', mode: 'no-cors',
        headers: {'Content-Type': 'text/plain;charset=utf-8'},
        body: cuerpoPedido
      });
      aviso('Comunicación enviada a ' + para.length + (para.length === 1 ? ' casilla' : ' casillas') +
        '. Si querés verificar el envío, está registrado en la planilla del Drive.', 'ok');
    }catch(err2){
      aviso('No se pudo enviar: ' + err2.message, 'err');
    }
  }
  btn.disabled = false; btn.textContent = 'Correo';
}

function copiarTexto(d){
  const t = textoDesvio(d);
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(t);
    aviso('Texto del desvío copiado', 'ok');
  }else{
    const ta = document.createElement('textarea');
    ta.value = t; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
    aviso('Texto del desvío copiado', 'ok');
  }
}

/* ================= SESIÓN ================= */
async function entrar(){
  const email = $('email').value.trim();
  const pass  = $('pass').value;
  if(!email || !pass){ aviso('Completá correo y contraseña', 'err'); return; }
  $('btnEntrar').disabled = true;
  try{
    const { data, error } = await sb.auth.signInWithPassword({email, password: pass});
    if(error) throw error;
    sesion = data.session;
    await verificarEditor();
    cerrarLogin();
    aviso(esEditor ? 'Sesión iniciada' : 'Sesión iniciada (solo consulta)', 'ok');
    document.body.classList.add('conSesion');
    if(!esEditor) $('quien').textContent = sesion.user.email.split('@')[0];
    await cargarDesvios();
  }catch(err){
    aviso('No se pudo ingresar: ' + err.message, 'err');
  }
  $('btnEntrar').disabled = false;
}

async function verificarEditor(){
  esEditor = false;
  if(!sesion) return;
  try{
    const { data } = await sb.from('editores').select('email,nombre,rol')
      .ilike('email', sesion.user.email).maybeSingle();
    esEditor = !!data;
    if(esEditor){
      $('quien').textContent = (data.nombre || sesion.user.email.split('@')[0]);
      document.body.classList.add('editor');
      cargarDestinatarios();
    }
  }catch(err){ esEditor = false; }
}

async function salir(){
  await sb.auth.signOut();
  if(modoSel) salirModoSel();
  sesion = null; esEditor = false; ed = null;
  document.body.classList.remove('editor');
  document.body.classList.remove('conSesion');
  $('quien').textContent = '';
  cerrarEditor();
  await cargarDesvios();
  aviso('Sesión cerrada');
}

function abrirLogin(){ $('login').classList.add('on'); }
function cerrarLogin(){ $('login').classList.remove('on'); $('pass').value = ''; }

/* ================= DATOS BASE (solo editores) ================= */
// Carga paradas.js, lineas.js y shapes.js (unos 3 MB entre los tres) la
// primera vez que hace falta editar. Si la conexión es mala (datos móviles
// en la calle) un <script> puede quedar colgado sin avisar: por eso hay un
// límite de tiempo, para que nunca se quede trabado en "Cargando…" para
// siempre y se pueda reintentar.
function cargarBase(){
  if(cargaBasePromesa) return cargaBasePromesa;   // ya hay una carga en curso: reusarla
  if(baseCargada) return Promise.resolve();
  if(window.D_PARADAS && window.D_VARS && window.D_SHAPES){ baseCargada = true; return Promise.resolve(); }
  cargaBasePromesa = new Promise((resolve, reject)=>{
    aviso('Cargando líneas y paradas…');
    let faltan = 3, terminado = false;
    const limite = setTimeout(()=>{
      if(terminado) return;
      terminado = true;
      cargaBasePromesa = null;
      reject(new Error('La conexión está lenta y no terminó de cargar. Probá de nuevo.'));
    }, 25000);
    const listo = ()=>{
      if(terminado) return;
      if(--faltan === 0){
        terminado = true;
        clearTimeout(limite);
        baseCargada = true; aviso(''); resolve();
      }
    };
    const falla = f => {
      if(terminado) return;
      terminado = true;
      clearTimeout(limite);
      cargaBasePromesa = null;
      reject(new Error('No se pudo cargar datos/' + f + '. Revisá la conexión y probá de nuevo.'));
    };
    for(const f of ['paradas.js','lineas.js','shapes.js']){
      const s = document.createElement('script');
      s.src = 'datos/' + f;
      s.onload = listo;
      s.onerror = ()=> falla(f);
      document.head.appendChild(s);
    }
  });
  return cargaBasePromesa;
}

function coordParada(cod){
  if(!window.__COORD){
    window.__COORD = new Map();
    window.__NOM = new Map();
    for(const p of (window.D_PARADAS || [])){ window.__COORD.set(p[0], [p[2], p[3]]); window.__NOM.set(p[0], p[1]); }
  }
  return window.__COORD.get(cod);
}
function nombreParada(cod){ coordParada(cod); return (window.__NOM && window.__NOM.get(cod)) || ''; }

function decodePolyline(str){
  let idx=0, lat=0, lon=0; const pts=[];
  while(idx < str.length){
    for(const w of [0,1]){
      let shift=0, result=0, b;
      do{ b = str.charCodeAt(idx++) - 63; result |= (b & 0x1f) << shift; shift += 5; }while(b >= 0x20);
      const d = (result & 1) ? ~(result >> 1) : (result >> 1);
      w === 0 ? lat += d : lon += d;
    }
    pts.push([lat/1e5, lon/1e5]);
  }
  return pts;
}


/* ================= BUSCAR LÍNEAS POR CALLE ================= */
let PARADAS_POR_LINEA = null;
function indiceLineas(){
  if(!PARADAS_POR_LINEA){
    PARADAS_POR_LINEA = new Map();          // código de parada -> Set de líneas
    for(const v of (window.D_VARS || [])){
      for(const c of v[9]){
        let s = PARADAS_POR_LINEA.get(c);
        if(!s){ s = new Set(); PARADAS_POR_LINEA.set(c, s); }
        s.add(v[0]);
      }
    }
  }
  return PARADAS_POR_LINEA;
}

const sinAcentos = s => String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');

// Un desvío puede tener un recorrido distinto por sentido: con calles de
// sentido único, la ida y la vuelta van por calles diferentes.
function trazVacio(){ return {A:{v:[], calles:[], texto:''}, B:{v:[], calles:[], texto:''}}; }

function trazDesde(d){
  const t = trazVacio();
  const r = (d.resumen && d.resumen.traz) || null;
  if(r){
    for(const s of ['A','B']) if(r[s]){
      t[s].v = (r[s].v || []).slice();
      t[s].calles = (r[s].calles || []).slice();
      t[s].texto = r[s].texto || '';
    }
    return t;
  }
  // desvíos guardados antes de esta función: un solo trazado
  const s = (d.sentido === 'B') ? 'B' : 'A';
  t[s].v = ((d.resumen && d.resumen.vertices) || d.recorrido || []).slice();
  t[s].calles = ((d.resumen && d.resumen.calles) || []).slice();
  t[s].texto = d.recorrido_texto || '';
  return t;
}

// Un desvío puede necesitar más de un trazado: cuando distintas líneas
// del mismo desvío van por recorridos diferentes. Cada grupo tiene sus
// propias líneas, su propio trazado (por sentido) y sus propias paradas.
function crearGrupo(){
  return { vars: [], sentidoFiltro: 'ambos', dibujando: 'A',
    traz: trazVacio(), suspendidas: [], provisorias: [] };
}

function gAct(){ return (ed && ed.grupos) ? ed.grupos[ed.grupoActivo] : null; }

function etiquetaGrupo(g, i){
  const ls = g.vars.map(function(v){ return v[0]; })
    .filter(function(x,j,arr){ return arr.indexOf(x) === j; });
  return 'Grupo ' + (i+1) + (ls.length ? ' — ' + ls.join(', ') : ' (sin líneas todavía)');
}

function pintarGrupos(){
  const sel = $('grupoSel');
  if(!sel || !ed) return;
  sel.innerHTML = '';
  ed.grupos.forEach(function(g, i){
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = etiquetaGrupo(g, i);
    sel.appendChild(o);
  });
  const oNuevo = document.createElement('option');
  oNuevo.value = 'nuevo';
  oNuevo.textContent = '+ Nuevo grupo (otro recorrido)';
  sel.appendChild(oNuevo);
  sel.value = String(ed.grupoActivo);
  const cont = $('grupoSelCont');
  if(cont) cont.style.display = ed.grupos.length > 1 ? 'block' : 'none';
}

function cambiarGrupo(v){
  if(!ed) return;
  if(v === 'nuevo'){
    ed.grupos.push(crearGrupo());
    ed.grupoActivo = ed.grupos.length - 1;
  }else{
    ed.grupoActivo = parseInt(v, 10) || 0;
  }
  $('calle').value = ''; $('resCalle').innerHTML = '';
  pintarGrupos(); pintarElegidos(); pintarDibujando(); dibujarEdicion();
  if(herramienta === 'suspender') dibujarParadasLinea();
}

// Mueve una línea del grupo activo a otro (o a uno nuevo), sin tocar el
// trazado de ninguno de los dos: el trazado pertenece al grupo, no a la línea.
function moverLineaAGrupo(cod, destino){
  if(!ed) return;
  const g = gAct();
  const idx = g.vars.findIndex(function(v){ return v[6] === cod; });
  if(idx < 0) return;
  const v = g.vars.splice(idx, 1)[0];
  let gd;
  if(destino === 'nuevo'){
    gd = crearGrupo();
    ed.grupos.push(gd);
  }else{
    gd = ed.grupos[parseInt(destino, 10)];
  }
  gd.vars.push(v);
  ed.grupoActivo = ed.grupos.indexOf(gd);
  pintarGrupos(); pintarElegidos(); pintarDibujando(); dibujarEdicion();
  if(herramienta === 'suspender') dibujarParadasLinea();
}

// sentidos que tienen trazado propio, del grupo activo (u otro si se pasa)
function sentidosConTrazado(g){
  g = g || gAct();
  const out = [];
  if(g){ for(const s of ['A','B']) if(g.traz[s].v.length > 1) out.push(s); }
  return out;
}

// ---------- Destino de cada sentido ("Hacia Pocitos" en vez de "Ida") ----------
// Cada variante trae una descripción "ORIGEN - DESTINO", pero el orden no es parejo
// entre líneas. Se ubica cada nombre (Pocitos, Ciudad Vieja…) mirando dónde terminan
// todas las variantes que lo mencionan, y el destino de una variante es el nombre que
// queda junto a su última parada.
let DEST_CENTROS = null, DEST_PARADAS = null;
const DEST_ABREV = { MDEO:'MONTEVIDEO', MVDEO:'MONTEVIDEO', CTRIO:'CENTRO', INDEPEN:'INDEPENDENCIA', TER:'TERMINAL', TERM:'TERMINAL', BR:'BULEVAR', BV:'BULEVAR', CJO:'COMPLEJO', FRIG:'FRIGORÍFICO', PYA:'PLAYA', PTA:'PUNTA', PZA:'PLAZA', GTA:'GRUTA', STA:'SANTA', STO:'SANTO', CNO:'CAMINO', AV:'AVENIDA',
  GRAL:'GENERAL', INSTR:'INSTRUCCIONES', TERM:'TERMINAL', HOSP:'HOSPITAL', PQUE:'PARQUE', PQ:'PARQUE' };
function destNorm(s){
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()
    .replace(/\([^)]*\)/g, ' ').replace(/\./g, ' ').split(/\s+/).filter(Boolean)
    .map(function(w){ return DEST_ABREV[w] || w; }).join(' ')
    .replace(/^C VIEJA$/, 'CIUDAD VIEJA').trim();
}
// "PTA. CARRETAS - C. VIEJA /POR COLONIA" → ["PTA. CARRETAS", "C. VIEJA"]
function destPartes(desc){
  const p = String(desc || '').split(/\s*-{1,3}\s*/).map(function(x){
    return x.split('/')[0].replace(/\([^)]*\)/g, ' ').replace(/\s+POR\s+.*$/i, '').replace(/\s+/g, ' ').trim();
  }).filter(function(x){ return x.length > 1; });
  if(p.length >= 2) return [p[0], p[p.length-1]];
  // suburbanas: "MDEO./PINAR (X AV.ITALIA)" → ["MDEO.", "PINAR"]
  const q = String(desc || '').replace(/\([^)]*\)/g, ' ').split('/').map(function(x){
    return x.replace(/\s+POR\s+.*$/i, '').replace(/\s+/g, ' ').trim(); }).filter(function(x){ return x.length > 1; });
  return q.length >= 2 ? [q[0], q[q.length-1]] : null;
}
function destPunto(id){
  if(!DEST_PARADAS){ DEST_PARADAS = new Map(); for(const p of (window.D_PARADAS || [])) DEST_PARADAS.set(p[0], [p[2], p[3]]); }
  return DEST_PARADAS.get(id) || null;
}
function destDist(a, b){ const dx = (a[1]-b[1]) * 0.82, dy = a[0]-b[0]; return dx*dx + dy*dy; }
function destCentros(){
  if(DEST_CENTROS) return DEST_CENTROS;
  // variantes con sus dos nombres y sus dos puntas
  const vs = [], cuenta = new Map();
  for(const v of (window.D_VARS || [])){
    const partes = destPartes(v[3]); const ps = v[9] || [];
    if(!partes || ps.length < 2) continue;
    const a = destPunto(ps[0]), b = destPunto(ps[ps.length-1]);
    if(!a || !b) continue;
    const k1 = destNorm(partes[0]), k2 = destNorm(partes[1]);
    if(!k1 || !k2 || k1 === k2) continue;
    vs.push({ k1, k2, a, b });
    cuenta.set(k1, (cuenta.get(k1) || 0) + 1); cuenta.set(k2, (cuenta.get(k2) || 0) + 1);
  }
  // De los nombres más frecuentes a los menos: cada nombre se ubica donde termina la mayor
  // cantidad de sus variantes; si su pareja ya está ubicada, solo cuenta la punta opuesta a ella.
  DEST_CENTROS = new Map();
  const R = 0.012 * 0.012;   // ~1,2 km
  const orden = [...cuenta.keys()].sort(function(x, y){ return cuenta.get(y) - cuenta.get(x); });
  const porNombre = new Map();
  for(const x of vs){ for(const k of [x.k1, x.k2]){ if(!porNombre.has(k)) porNombre.set(k, []); porNombre.get(k).push(x); } }
  for(const k of orden){
    let pts = [];
    for(const x of porNombre.get(k)){
      const pareja = DEST_CENTROS.get(x.k1 === k ? x.k2 : x.k1);
      if(pareja) pts.push(destDist(x.a, pareja.punto) > destDist(x.b, pareja.punto) ? x.a : x.b);
      else pts.push(x.a, x.b);
    }
    if(pts.length > 240) pts = pts.filter(function(_, i){ return i % Math.ceil(pts.length/240) === 0; });
    let mejor = null, mejorN = -1, mejorSuma = Infinity;
    for(const p of pts){
      let n = 0, suma = 0;
      for(const q of pts){ const d = destDist(p, q); if(d <= R){ n++; suma += d; } }
      if(n > mejorN || (n === mejorN && suma < mejorSuma)){ mejorN = n; mejorSuma = suma; mejor = p; }
    }
    DEST_CENTROS.set(k, { punto: mejor, n: cuenta.get(k) });
  }
  return DEST_CENTROS;
}
function destLindo(s){
  const chicas = ['de','del','la','las','los','y','e'];
  const conTildes = String(s || '').toUpperCase().replace(/\([^)]*\)/g, ' ').replace(/\./g, ' ').split(/\s+/).filter(Boolean)
    .map(function(w){ return DEST_ABREV[w] || w; }).join(' ').replace(/^C VIEJA$/, 'CIUDAD VIEJA');
  return conTildes.toLowerCase().split(' ').map(function(w, i){
    if(/^(uam|ute|ancap|antel|cutcsa)$/.test(w)) return w.toUpperCase();
    return (i && chicas.indexOf(w) >= 0) ? w : w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ');
}
// Destino (nombre lindo) de una variante, o null si no se puede saber
function destinoVariante(v){
  const partes = destPartes(v[3]); const ps = v[9] || [];
  if(!partes || ps.length < 2) return null;
  const ini = destPunto(ps[0]), fin = destPunto(ps[ps.length-1]);
  if(!ini || !fin) return null;
  const C = destCentros();
  const c1 = C.get(destNorm(partes[0])), c2 = C.get(destNorm(partes[1]));
  if(!c1 || !c2) return null;
  const directo = destDist(fin, c1.punto) + destDist(ini, c2.punto);   // termina en el primer nombre
  const cruzado = destDist(fin, c2.punto) + destDist(ini, c1.punto);   // termina en el segundo
  return destLindo(directo <= cruzado ? partes[0] : partes[1]);
}
// índice (0 o 1) del nombre que es destino; para verificar
function destinoIndice(v){
  const partes = destPartes(v[3]); const ps = v[9] || [];
  if(!partes || ps.length < 2) return -1;
  const ini = destPunto(ps[0]), fin = destPunto(ps[ps.length-1]); const C = destCentros();
  const c1 = C.get(destNorm(partes[0])), c2 = C.get(destNorm(partes[1]));
  if(!ini || !fin || !c1 || !c2) return -1;
  return (destDist(fin, c1.punto) + destDist(ini, c2.punto)) <= (destDist(fin, c2.punto) + destDist(ini, c1.punto)) ? 0 : 1;
}
// Hacia dónde se mueven las variantes de un sentido (de su primera a su última parada).
// Se toma la dirección promedio y se nombra si el 70 % de las líneas va para ese lado (±60°).
function rumboGeneral(vars, s){
  const angs = [];
  for(const v of (vars || [])) if((v[4] || 'A') === s){
    const ps = v[9] || []; if(ps.length < 2) continue;
    const a = destPunto(ps[0]), b = destPunto(ps[ps.length-1]); if(!a || !b) continue;
    const dx = (b[1] - a[1]) * 0.82, dy = b[0] - a[0];
    if(dx*dx + dy*dy < 0.01 * 0.01) continue;                 // recorridos muy cortos no cuentan
    angs.push(Math.atan2(dy, dx));                            // 0 = Este, π/2 = Norte
  }
  if(angs.length < 2) return null;
  const mx = angs.reduce(function(t, x){ return t + Math.cos(x); }, 0), my = angs.reduce(function(t, x){ return t + Math.sin(x); }, 0);
  const media = Math.atan2(my, mx);
  const cerca = angs.filter(function(x){ let d = Math.abs(x - media); if(d > Math.PI) d = 2*Math.PI - d; return d <= Math.PI / 3; }).length;
  if(cerca < angs.length * 0.7) return null;
  const nombres = ['Este', 'Noreste', 'Norte', 'Noroeste', 'Oeste', 'Suroeste', 'Sur', 'Sureste'];
  const grados = (media * 180 / Math.PI + 360) % 360;
  return nombres[Math.round(grados / 45) % 8];
}
// "Hacia Pocitos" / "Hacia Pocitos / Punta Carretas" para un sentido de un grupo de variantes
function etiquetaSentido(vars, s){
  const cuenta = new Map();   // destino → cantidad de líneas que van hacia ahí
  for(const v of (vars || [])) if((v[4] || 'A') === s){
    let d = destinoVariante(v);
    if(!d) for(const o of (window.D_VARS || [])){
      if(o[0] === v[0] && (o[4] || 'A') === s && o !== v){ d = destinoVariante(o); if(d) break; }
    }
    if(d) cuenta.set(d, (cuenta.get(d) || 0) + 1);
  }
  const generico = s === 'B' ? 'Vuelta' : 'Ida';
  if(!cuenta.size) return generico;
  // Solo se nombra el destino si uno, dos o tres destinos juntan la mayoría de las líneas (60 % o más);
  // si van repartidas a muchos lugares, un "Hacia…" confundiría más de lo que aclara.
  const todos = [...cuenta.keys()].sort(function(x, y){ return cuenta.get(y) - cuenta.get(x); });
  const total = [...cuenta.values()].reduce(function(a, b){ return a + b; }, 0);
  // Solo se juntan destinos de la misma zona que el principal (a menos de ~2 km): si no, van para lados distintos
  const C = destCentros(), lugar = function(d){ const c = C.get(destNorm(d)); return c ? c.punto : null; };
  const p0 = lugar(todos[0]);
  const ds = todos.filter(function(d, i){ const p = lugar(d); return i === 0 || (p0 && p && destDist(p0, p) <= 0.018 * 0.018); });
  let suma = 0;
  for(let k = 0; k < Math.min(3, ds.length); k++){
    suma += cuenta.get(ds[k]);
    if(suma >= total * 0.6) return 'Hacia ' + ds.slice(0, k + 1).join(' / ');
  }
  // Destinos muy repartidos: se nombra la dirección general si la mayoría (70 %) va para el mismo lado
  const rumbo = rumboGeneral(vars, s);
  return rumbo ? 'Hacia el ' + rumbo : generico;
}

// Rótulo de un sentido del grupo: "Hacia Pocitos" (o "Ida"/"Vuelta" si no hay datos)
function rotuloSentido(g, s){
  g = g || gAct();
  return etiquetaSentido(g ? g.vars : [], s);
}
// sentidos que tienen variantes elegidas en el grupo (los que de verdad pasan por el corte)
function sentidosConLineas(g){
  g = g || gAct();
  const out = [];
  if(g) for(const s of ['A','B']) if(g.vars.some(function(v){ return (v[4] || 'A') === s; })) out.push(s);
  return out;
}

function nombreSentido(s){
  const r = rotuloSentido(null, s);
  return /^Hacia /.test(r) ? 'h' + r.slice(1) : (s === 'B' ? 'vuelta' : 'ida');
}

// el sentido que se está dibujando ahora, del grupo activo
function trazActual(){
  const g = gAct();
  return g ? (g.traz[g.dibujando] || g.traz.A) : trazVacio().A;
}

// Devuelve la traza de una variante como una o varias polilíneas.
// En los recorridos sin trazado oficial los puntos son las paradas: si dos
// quedan a más de 800 m, el tramo recto entre ellas no representa nada real
// (hay casos de 10 km cruzando la ciudad), así que se corta ahí.
function trazaDe(v){
  const oficial = !!(v[8] && window.D_SHAPES && window.D_SHAPES[v[6]]);
  const pts = oficial ? decodePolyline(window.D_SHAPES[v[6]])
                      : v[9].map(coordParada).filter(Boolean);
  if(oficial) return {oficial:true, partes: pts.length > 1 ? [pts] : []};
  const partes = [];
  let actual = [];
  for(let i = 0; i < pts.length; i++){
    if(!actual.length){ actual.push(pts[i]); continue; }
    const a = actual[actual.length-1], b = pts[i];
    const dx = (b[1]-a[1])*KX, dy = (b[0]-a[0])*KY;
    if(dx*dx + dy*dy > 800*800){
      if(actual.length > 1) partes.push(actual);
      actual = [b];
    }else actual.push(b);
  }
  if(actual.length > 1) partes.push(actual);
  return {oficial:false, partes: partes};
}

// ---------- índice de recorridos: qué líneas circulan por cada punto ----------
let REJILLA = null, TRAZAS = null;
const CELDA = 0.0012;        // ~130 m
const RADIO = 45;            // metros: media calzada más el error del trazado

function indiceRecorridos(){
  if(REJILLA) return REJILLA;
  REJILLA = new Map();
  TRAZAS = [];
  for(let vi = 0; vi < (window.D_VARS || []).length; vi++){
    const v = D_VARS[vi];
    const t = trazaDe(v);
    const pts = [];
    for(const parte of t.partes){ for(const p of parte) pts.push(p); }
    TRAZAS.push(t.partes);
    const marcar = function(la, lo){
      const k = Math.round(la/CELDA) + '|' + Math.round(lo/CELDA);
      let s = REJILLA.get(k);
      if(!s){ s = new Set(); REJILLA.set(k, s); }
      s.add(vi);
    };
    for(const parte of t.partes) for(let i = 0; i < parte.length; i++){
      const p = parte[i], q = parte[i+1];
      marcar(p[0], p[1]);
      if(!q) continue;
      // se marcan también las celdas intermedias: en los recorridos sin trazado
      // oficial los puntos son las paradas y quedan lejos entre sí
      const dx = (q[1]-p[1])*KX, dy = (q[0]-p[0])*KY;
      const pasos = Math.min(40, Math.floor(Math.sqrt(dx*dx + dy*dy)/60));
      for(let k = 1; k <= pasos; k++)
        marcar(p[0] + (q[0]-p[0])*k/pasos, p[1] + (q[1]-p[1])*k/pasos);
    }
  }
  return REJILLA;
}

// distancia de un punto al tramo entre a y b, en metros al cuadrado
function distTramo(lat, lon, a, b){
  const px = (lon-a[1])*KX, py = (lat-a[0])*KY;
  const vx = (b[1]-a[1])*KX, vy = (b[0]-a[0])*KY;
  const L2 = vx*vx + vy*vy;
  let t = L2 ? (px*vx + py*vy)/L2 : 0;
  t = t < 0 ? 0 : (t > 1 ? 1 : t);
  const dx = px - vx*t, dy = py - vy*t;
  return dx*dx + dy*dy;
}

function pasaPor(vi, lat, lon, radio){
  const partes = TRAZAS[vi], r2 = radio*radio;
  if(!partes || !partes.length) return false;
  for(const pts of partes)
    for(let i = 0; i < pts.length-1; i++)
      if(distTramo(lat, lon, pts[i], pts[i+1]) <= r2) return true;
  return false;
}

// Variantes que realmente circulan por un punto
function variantesCerca(lat, lon, radio){
  const g = indiceRecorridos();
  const r = radio || RADIO;
  const kx = Math.round(lat/CELDA), ky = Math.round(lon/CELDA);
  const cand = new Set();
  for(let i = -1; i <= 1; i++) for(let j = -1; j <= 1; j++){
    const s = g.get((kx+i) + '|' + (ky+j));
    if(s) for(const vi of s) cand.add(vi);
  }
  const out = new Set();
  for(const vi of cand) if(pasaPor(vi, lat, lon, r)) out.add(vi);
  return out;
}

const sinAcentos2 = sinAcentos;

// ---------- búsqueda por cruce o por calle ----------
let CRUCE_ELEGIDO = null;

function buscarPorCalle(txt){
  const cont = $('resCalle');
  cont.innerHTML = '';
  const crudo = sinAcentos(txt).trim();
  if(crudo.length < 3){ resaltarParadasCalle([]); CRUCE_ELEGIDO = null; return; }
  if(typeof CRUCES === 'undefined'){
    asegurarCalles();
    cont.innerHTML = '<div class="nada">Cargando el callejero…</div>';
    return;
  }
  const partes = crudo.split(/\s+y\s+|\s+esq\.?\s+|\s*[\/,&]\s*/).map(function(s){ return s.trim(); })
    .filter(function(s){ return s.length >= 3; });
  if(!partes.length){ resaltarParadasCalle([]); return; }

  // nombres de calle que coinciden con cada término
  const coincide = partes.map(function(t){
    const s = new Set();
    for(let i = 0; i < CALLES_N.length; i++) if(sinAcentos(CALLES_N[i]).indexOf(t) >= 0) s.add(i);
    return s;
  });
  if(coincide.some(function(s){ return !s.size; })){
    cont.innerHTML = '<div class="nada">No hay ninguna calle con ese nombre</div>';
    resaltarParadasCalle([]);
    return;
  }

  let puntos = [];      // dónde buscar líneas
  let etiqueta = '';
  let otros = 0;

  if(partes.length > 1){
    // cruces donde estén todas las calles nombradas
    const cand = [];
    for(const c of CRUCES){
      const ids = c.slice(2);
      let ok = true;
      for(const s of coincide){
        let hay = false;
        for(const id of ids) if(s.has(id)){ hay = true; break; }
        if(!hay){ ok = false; break; }
      }
      if(ok) cand.push(c);
    }
    if(!cand.length){
      cont.innerHTML = '<div class="nada">Esas calles no se cruzan. Probá con una sola calle.</div>';
      resaltarParadasCalle([]);
      return;
    }
    // agrupar los nodos del mismo cruce y quedarse con el de más líneas
    const grupos = [];
    for(const c of cand){
      let puesto = false;
      for(const g of grupos){
        const dx = (c[1]-g.lon)*KX, dy = (c[0]-g.lat)*KY;
        if(dx*dx + dy*dy <= 250*250){ g.n++; puesto = true; break; }
      }
      if(!puesto) grupos.push({lat:c[0], lon:c[1], n:1});
    }
    for(const g of grupos){
      const vs = variantesCerca(g.lat, g.lon);
      const ls = new Set();
      for(const vi of vs) ls.add(D_VARS[vi][0]);
      g.lineas = ls.size;
      g.enMontevideo = paradaMasCerca(g.lat, g.lon, 900);
    }
    grupos.sort(function(x, y){
      return ((y.enMontevideo?1:0) - (x.enMontevideo?1:0)) || (y.lineas - x.lineas);
    });
    const elegido = grupos[0];
    CRUCE_ELEGIDO = elegido;
    puntos = [[elegido.lat, elegido.lon]];
    otros = grupos.length - 1;
    etiqueta = 'cruce';
  }else{
    // calle entera: todos los puntos de su traza
    const ids = coincide[0];
    for(const c of CALLES) if(ids.has(c[0])) puntos.push([c[1], c[2]]);
    CRUCE_ELEGIDO = null;
    etiqueta = 'calle';
    // si la calle tiene tramos en zonas muy separadas, se queda el grupo mayor
    puntos = grupoPrincipal(puntos);
  }

  // líneas que circulan por esos puntos
  const conteo = new Map();
  for(const pt of puntos){
    for(const vi of variantesCerca(pt[0], pt[1])){
      const v = D_VARS[vi];
      let e = conteo.get(v[0]);
      if(!e){ e = {n:0, vars:new Set()}; conteo.set(v[0], e); }
      e.n++; e.vars.add(vi);
    }
  }
  // En una calle entera, las líneas que solo la cruzan tocan un punto suelto.
  // Se piden al menos dos puntos de la traza para considerar que circulan por ella.
  if(!CRUCE_ELEGIDO && puntos.length >= 4){
    const filtrado = new Map();
    conteo.forEach(function(e, l){ if(e.n >= 2) filtrado.set(l, e); });
    if(filtrado.size){ conteo.clear(); filtrado.forEach(function(e, l){ conteo.set(l, e); }); }
  }
  if(!conteo.size){
    cont.innerHTML = '<div class="nada">No circula ninguna línea por ahí</div>';
    resaltarParadasCalle([]);
    return;
  }

  const orden = Array.from(conteo.entries()).sort(function(a2, b2){
    if(b2[1].n !== a2[1].n) return b2[1].n - a2[1].n;
    const na = parseInt(a2[0],10), nb = parseInt(b2[0],10);
    if(Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return a2[0] < b2[0] ? -1 : 1;
  });

  if(orden.length > 1){
    const acc = document.createElement('div');
    acc.className = 'accCalle';
    const bTodas = document.createElement('button');
    bTodas.className = 'mini';
    bTodas.textContent = 'Todas se desvían (' + orden.length + ')';
    bTodas.onclick = function(){
      for(const par of orden) if(!lineaElegida(par[0])) alternarLinea(par[0], par[1].vars);
      buscarPorCalle($('calle').value);
    };
    acc.appendChild(bTodas);
    if(orden.some(function(par){ return lineaElegida(par[0]); })){
      const bNada = document.createElement('button');
      bNada.className = 'mini';
      bNada.textContent = 'Quitar todas';
      bNada.onclick = function(){
        for(const par of orden) if(lineaElegida(par[0])) alternarLinea(par[0], par[1].vars);
        buscarPorCalle($('calle').value);
      };
      acc.appendChild(bNada);
    }
    cont.appendChild(acc);
  }

  const cab = document.createElement('div');
  cab.className = 'nada';
  cab.textContent = orden.length + (orden.length === 1 ? ' línea circula' : ' líneas circulan') +
    ' por ' + (etiqueta === 'cruce' ? 'ese cruce' : 'esa calle') +
    (otros ? ' · hay ' + otros + ' cruce' + (otros===1?'':'s') + ' más con esos nombres' : '') +
    ' · tocá las que se desvían';
  cont.appendChild(cab);

  for(const par of orden.slice(0, 80)){
    const linea = par[0], info = par[1];
    const b = document.createElement('button');
    b.className = 'lchip' + (lineaElegida(linea) ? ' on' : '');
    b.innerHTML = '<b></b>';
    b.querySelector('b').textContent = linea;
    b.title = 'Línea ' + linea + ' — tocar para sumarla al desvío';
    b.onclick = (function(l, vars){ return function(){
      alternarLinea(l, vars);
      buscarPorCalle($('calle').value);
    }; })(linea, info.vars);
    cont.appendChild(b);
  }

  marcarPuntos(puntos);
}

// agrupa puntos encadenando los que están a menos de 5 km y devuelve el grupo mayor
// Agrupa los puntos de traza por cercanía, para separar calles homónimas
// lejanas entre sí (o, dentro de la misma Montevideo, dos calles distintas
// que comparten una palabra en el nombre — p. ej. "Dr. Joaquín de Salterain"
// y "Eduardo Salterain y Herrera").
function agruparPorCercania(pts){
  if(pts.length < 3) return [pts];
  const n = pts.length, g = new Array(n).fill(-1);
  let c = 0;
  for(let i = 0; i < n; i++){
    if(g[i] >= 0) continue;
    const gi = c++;
    g[i] = gi;
    const cola = [i];
    while(cola.length){
      const k = cola.pop();
      for(let j = 0; j < n; j++){
        if(g[j] >= 0) continue;
        const dx = (pts[k][1]-pts[j][1])*KX, dy = (pts[k][0]-pts[j][0])*KY;
        if(dx*dx + dy*dy <= 5000*5000){ g[j] = gi; cola.push(j); }
      }
    }
  }
  const grupos = [];
  for(let i = 0; i < c; i++) grupos.push([]);
  for(let i = 0; i < n; i++) grupos[g[i]].push(pts[i]);
  grupos.sort(function(a, b){ return b.length - a.length; });
  return grupos;
}

// Cuántas líneas circulan "de verdad" por un conjunto de puntos: exige que
// aparezcan cerca de al menos dos de ellos cuando hay puntos suficientes
// como para que eso distinga circular de solo cruzar (mismo criterio que
// se usa para la calle entera más abajo).
function contarLineasDe(pts){
  const conteo = new Map();
  for(const p of pts) for(const vi of variantesCerca(p[0], p[1])){
    const l = D_VARS[vi][0];
    conteo.set(l, (conteo.get(l) || 0) + 1);
  }
  const minimo = pts.length >= 4 ? 2 : 1;
  let n2 = 0;
  conteo.forEach(function(cant){ if(cant >= minimo) n2++; });
  return n2;
}

// Se queda con el grupo por el que de verdad circulan líneas, no con el que
// tiene más tramos: una calle puede tener muchos tramos digitalizados y
// ninguna línea, y ese no es el resultado que le sirve a quien busca.
function grupoPrincipal(pts){
  const grupos = agruparPorCercania(pts);
  if(grupos.length === 1) return grupos[0];
  let mejor = grupos[0], mejorN = contarLineasDe(grupos[0]);
  for(let i = 1; i < grupos.length; i++){
    const n2 = contarLineasDe(grupos[i]);
    if(n2 > mejorN){ mejor = grupos[i]; mejorN = n2; }
  }
  return mejor;
}

function paradaMasCerca(lat, lon, radio){
  for(const p of (window.D_PARADAS || [])){
    if(!p[5]) continue;                       // solo las de la capital
    const dx = (p[3]-lon)*KX, dy = (p[2]-lat)*KY;
    if(dx*dx + dy*dy <= radio*radio) return true;
  }
  return false;
}

function lineaElegida(linea){
  const g = gAct();
  return !!(g && g.vars.some(function(v){ return v[0] === linea; }));
}

// Al tocar una línea se suman sus recorridos que realmente pasan por esas paradas,
// dentro del grupo activo.
function alternarLinea(linea, vars){
  const g = gAct();
  if(!g) return;
  if(lineaElegida(linea)){
    g.vars = g.vars.filter(function(v){ return v[0] !== linea; });
    pintarElegidos(); dibujarEdicion();
    return;
  }
  let cand = [];
  if(vars && vars.size){
    for(const vi of vars) if(D_VARS[vi][0] === linea) cand.push(D_VARS[vi]);
  }
  if(!cand.length) cand = (window.D_VARS || []).filter(function(v){ return v[0] === linea && v[5] === 1; });
  // se prefiere el recorrido máximo de cada sentido
  const porSentido = {};
  for(const v of cand){
    const s = v[4] || 'A';
    if(!porSentido[s] || (v[5] && !porSentido[s][5])) porSentido[s] = v;
  }
  let nuevos = Object.keys(porSentido).map(function(k){ return porSentido[k]; });
  if(g.sentidoFiltro === 'A' || g.sentidoFiltro === 'B')
    nuevos = nuevos.filter(function(v){ return (v[4] || 'A') === g.sentidoFiltro; });
  if(!nuevos.length){ aviso('La línea ' + linea + ' no tiene recorridos por ahí', 'err'); return; }
  for(const v of nuevos) g.vars.push(v);
  pintarElegidos(); dibujarEdicion();
  if(herramienta === 'suspender') dibujarParadasLinea();
}

function quitarVariante(cod){
  const g = gAct();
  if(!g) return;
  g.vars = g.vars.filter(function(v){ return v[6] !== cod; });
  pintarElegidos(); dibujarEdicion();
  if(herramienta === 'suspender') dibujarParadasLinea();
  buscarPorCalle($('calle').value);
}

// Barra para elegir qué sentido se está trazando, dentro del grupo activo
function pintarDibujando(){
  const cont = $('dibujandoSel');
  const g = gAct();
  if(!cont || !g) return;
  const conLineas = sentidosConLineas(g);
  const dos = (g.sentidoFiltro === 'ambos') && conLineas.length !== 1;
  // si por el corte pasa un solo sentido, se traza ese y no se ofrece el otro
  if(g.sentidoFiltro === 'ambos' && conLineas.length === 1) g.dibujando = conLineas[0];
  cont.style.display = dos ? 'flex' : 'none';
  cont.innerHTML = '';
  if(dos){
    for(const s of ['A','B']){
      const b = document.createElement('button');
      b.className = 'chip';
      const n = g.traz[s].v.length;
      b.textContent = rotuloSentido(g, s) + (n ? ' (' + n + ')' : '');
      b.setAttribute('aria-pressed', String(g.dibujando === s));
      b.onclick = (function(x){ return function(){ cambiarDibujando(x); }; })(s);
      cont.appendChild(b);
    }
  }else if(g.sentidoFiltro === 'A' || g.sentidoFiltro === 'B'){
    g.dibujando = g.sentidoFiltro;
  }
  const t = trazActual();
  const campo = $('edRecorrido');
  if(campo){
    campo.value = t.texto || '';
    campo.dataset.tocado = t.tocado ? '1' : '0';
    campo.placeholder = 'Calles del recorrido de ' + nombreSentido(g.dibujando);
  }
  const ay = $('edAyudaSentido');
  if(ay) ay.textContent = dos
    ? 'Estás trazando el recorrido de ' + nombreSentido(g.dibujando) +
      '. Cambiá de sentido para trazar el otro: con calles de sentido único no coinciden.'
    : (conLineas.length === 1 && g.sentidoFiltro === 'ambos'
        ? 'Por el corte pasa un solo sentido: ' + rotuloSentido(g, conLineas[0]) + '.' : '');
}

function cambiarDibujando(s){
  const g = gAct();
  if(!g) return;
  // se guarda lo escrito en el sentido que se deja
  const campo = $('edRecorrido');
  if(campo){
    trazActual().texto = campo.value.trim();
    trazActual().tocado = campo.dataset.tocado === '1';
  }
  g.dibujando = s;
  pintarDibujando();
  dibujarEdicion();
}

function cambiarSentido(s){
  const g = gAct();
  if(!g) return;
  g.sentidoFiltro = s;
  if(s === 'A' || s === 'B'){
    g.vars = g.vars.filter(function(v){ return (v[4] || 'A') === s; });
    g.dibujando = s;
  }
  pintarElegidos(); pintarDibujando(); dibujarEdicion();
  if(herramienta === 'suspender') dibujarParadasLinea();
  if($('calle').value.trim()) buscarPorCalle($('calle').value);
}

function pintarSentido(){
  const cont = $('sentidoSel');
  const g = gAct();
  if(!cont || !g) return;
  cont.innerHTML = '';
  const solo = function(x){ const r = rotuloSentido(g, x); return /^Hacia /.test(r) ? 'Solo h' + r.slice(1) : (x === 'A' ? 'Solo ida' : 'Solo vuelta'); };
  const ops = [['ambos','Ambos sentidos'], ['A', solo('A')], ['B', solo('B')]];
  for(const o of ops){
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = o[1];
    b.setAttribute('aria-pressed', String(g.sentidoFiltro === o[0]));
    b.onclick = (function(s){ return function(){ cambiarSentido(s); }; })(o[0]);
    cont.appendChild(b);
  }
}

function pintarElegidos(){
  const cont = $('elegidos');
  const g = gAct();
  if(!cont) return;
  pintarSentido();
  cont.innerHTML = '';
  if(!g || !g.vars.length){
    cont.innerHTML = '<div class="nada">Todavía no elegiste ningún recorrido.</div>';
    $('edNotaVar').textContent = '';
    return;
  }
  const lineasDistintas = g.vars.map(function(v){ return v[0]; })
    .filter(function(x,i,arr){ return arr.indexOf(x) === i; }).length;
  const res = document.createElement('div');
  res.className = 'nada';
  res.textContent = lineasDistintas + (lineasDistintas === 1 ? ' línea' : ' líneas') + ' · ' +
    g.vars.length + (g.vars.length === 1 ? ' recorrido' : ' recorridos') +
    ' · mismo trazado y mismas paradas para éstas';
  cont.appendChild(res);
  // agrupadas por sentido, con el destino de cada línea en su propio renglón
  const porLado = {A: [], B: []};
  for(const v of g.vars) (porLado[v[4] === 'B' ? 'B' : 'A']).push(v);
  const rotulo = {A: rotuloSentido(g, 'A'), B: rotuloSentido(g, 'B')};
  const hayAmbos = porLado.A.length && porLado.B.length;
  const hayOtrosGrupos = ed.grupos.length > 1;
  for(const s of ['A', 'B']){
    if(!porLado[s].length) continue;
    if(hayAmbos){
      const tit = document.createElement('div');
      tit.className = 'tituloSentido';
      tit.textContent = rotulo[s];
      cont.appendChild(tit);
    }
    for(const v of porLado[s]){
      const el = document.createElement('div');
      el.className = 'eleg';
      el.innerHTML = '<b></b><span></span>' +
        (hayOtrosGrupos ? '<select title="Mover a otro grupo"></select>' : '') +
        '<button title="Quitar">\u00d7</button>';
      el.querySelector('b').textContent = v[0];
      el.querySelector('span').textContent = v[3] + (v[5] ? '' : ' · corto');
      if(hayOtrosGrupos){
        const mv = el.querySelector('select');
        mv.innerHTML = '<option value="">Mover a…</option>';
        ed.grupos.forEach(function(og, i){
          if(i === ed.grupoActivo) return;
          const o = document.createElement('option');
          o.value = String(i);
          o.textContent = etiquetaGrupo(og, i);
          mv.appendChild(o);
        });
        const oN = document.createElement('option');
        oN.value = 'nuevo'; oN.textContent = '+ Nuevo grupo';
        mv.appendChild(oN);
        mv.onchange = (function(cod){ return function(){
          if(mv.value) moverLineaAGrupo(cod, mv.value);
        }; })(v[6]);
      }
      el.querySelector('button').onclick = (function(c){ return function(){ quitarVariante(c); }; })(v[6]);
      cont.appendChild(el);
    }
  }
  const aprox = g.vars.filter(function(v){ return !v[8]; }).length;
  $('edNotaVar').textContent = aprox
    ? aprox + ' de los recorridos elegidos no tienen trazado oficial del SIG: se dibujan punteados, uniendo sus paradas en línea recta, así que atraviesan manzanas. Son solo referencia y no afectan al desvío que trazás.'
    : '';
}

let capaCalle = null;

function marcarPuntos(pts){
  if(capaCalle){ capaCalle.remove(); capaCalle = null; }
  if(!pts || !pts.length) return;
  capaCalle = L.layerGroup();
  if(CRUCE_ELEGIDO){
    // un cruce: se marca el punto exacto
    capaCalle.addLayer(L.circleMarker([CRUCE_ELEGIDO.lat, CRUCE_ELEGIDO.lon],
      {radius:11, color:'#7B2D8E', weight:3, fillColor:'#E3CCEC', fillOpacity:.55, renderer}));
    capaCalle.addTo(mapa);
    mapa.setView([CRUCE_ELEGIDO.lat, CRUCE_ELEGIDO.lon], Math.max(mapa.getZoom(), 16));
    return;
  }
  for(const p of pts){
    capaCalle.addLayer(L.circleMarker(p, {radius:4, color:'#7B2D8E', weight:2,
      fillColor:'#E3CCEC', fillOpacity:.9, renderer, interactive:false}));
  }
  capaCalle.addTo(mapa);
  mapa.fitBounds(L.latLngBounds(pts), {padding:[40,40]});
}

// se mantiene el nombre anterior por compatibilidad
function resaltarParadasCalle(pts){ marcarPuntos(pts); }

/* ================= EDITOR ================= */
async function nuevoDesvio(){
  try{ await cargarBase(); }
  catch(err){ aviso(err.message, 'err'); return; }
  ed = {id:null, linea:'', variantes:[], sentido:null, titulo:'', motivo:'', observaciones:'',
        principal:'', entre:'',
        estado:'borrador', desde:null, hasta:null, recorrido:[],
        grupos:[crearGrupo()], grupoActivo:0};
  abrirEditor();
}

// Reconstruye los grupos de un desvío ya guardado. Los guardados con esta
// función (resumen.grupos) traen la separación completa; los guardados
// antes se leen como un único grupo con todo lo que tenían.
function gruposDesde(d){
  const rg = (d.resumen && d.resumen.grupos) || null;
  if(rg && rg.length){
    return rg.map(function(g){
      const vars = (g.variantes || []).map(function(cv){
        return (window.D_VARS || []).find(function(x){ return x[6] === cv; });
      }).filter(Boolean);
      const traz = trazVacio();
      for(const s of ['A','B']) if(g.traz && g.traz[s]){
        traz[s].v = (g.traz[s].v || []).slice();
        traz[s].calles = (g.traz[s].calles || []).slice();
        traz[s].texto = g.traz[s].texto || '';
      }
      return {
        vars: vars,
        sentidoFiltro: g.sentidoFiltro || 'ambos',
        dibujando: (traz.B.v.length && !traz.A.v.length) ? 'B' : 'A',
        traz: traz,
        suspendidas: (g.paradas_suspendidas || []).map(function(p){ return p.cod; }),
        provisorias: (g.provisorias || []).map(function(p){ return Object.assign({}, p); })
      };
    });
  }
  // formato anterior a los grupos: todo el desvío era un único grupo
  const elegidas = (d.variantes || []).map(function(cv){
    return (window.D_VARS || []).find(function(x){ return x[6] === cv; });
  }).filter(Boolean);
  const g0 = crearGrupo();
  g0.vars = elegidas;
  g0.sentidoFiltro = (d.sentido === 'A' ? 'A' : (d.sentido === 'B' ? 'B' : 'ambos'));
  g0.dibujando = (d.sentido === 'B' ? 'B' : 'A');
  g0.traz = trazDesde(d);
  g0.suspendidas = (d.paradas_suspendidas || []).slice();
  g0.provisorias = (d.paradas_provisorias || []).map(function(p){ return Object.assign({}, p); });
  return [g0];
}

async function editarDesvio(d){
  try{ await cargarBase(); }
  catch(err){ aviso(err.message, 'err'); return; }
  ed = {id:d.id, linea:d.linea, variantes:d.variantes || [], sentido:d.sentido,
        titulo:d.titulo, motivo:d.motivo || '', observaciones:d.observaciones || '',
        principal:d.principal || '', entre:d.entre || '',
        estado:d.estado, desde:d.desde, hasta:d.hasta,
        recorrido:(d.recorrido || []).slice(),
        grupos: gruposDesde(d), grupoActivo: 0};
  abrirEditor();
}

function abrirEditor(){
  if(EXP) cerrarExpediente(true);
  if(modoSel) salirModoSel();
  modo = 'editor';
  document.body.classList.add('editando');
  $('panelEditor').classList.add('on');
  const as = document.querySelector('aside');
  if(as) as.scrollTop = 0;
  $('edLinea').value = ed.linea || '';
  $('edTitulo').value = ed.titulo || '';
  $('edMotivo').value = ed.motivo || '';
  pintarDibujando();
  $('edPrincipal').value = ed.principal || '';
  $('edEntre').value = ed.entre || '';
  $('edObs').value = ed.observaciones || '';
  $('edDesde').value = fechaAtexto(ed.desde);
  $('edHasta').value = fechaAtexto(ed.hasta);
  $('edVariante').innerHTML = '';
  $('calle').value = ''; $('resCalle').innerHTML = '';
  pintarGrupos();
  pintarElegidos();
  herramienta = null;
  pintarHerramientas();
  dibujarEdicion();
}

function cerrarEditor(){
  modo = 'visor';
  document.body.classList.remove('editando');
  ed = null;
  herramienta = null;
  $('panelEditor').classList.remove('on');
  if(capaCalle){ capaCalle.remove(); capaCalle = null; }
  $('calle').value = ''; $('resCalle').innerHTML = '';
  capaEdicion.clearLayers();
  capaParadas.remove();
  dibujarDesvios();
}

function buscarVariantes(txt){
  if(!ed) return;
  const q = String(txt).trim();
  const sel = $('edVariante');
  sel.innerHTML = '';
  if(!q || !window.D_VARS) return;
  const hits = window.D_VARS.filter(v => v[0] === q).slice(0, 40);
  if(!hits.length){
    sel.innerHTML = '<option value="">— sin variantes para esa línea —</option>';
    return;
  }
  sel.innerHTML = '<option value="">— elegir recorrido —</option>';
  for(const v of hits){
    const o = document.createElement('option');
    o.value = v[6];
    o.textContent = (v[4] === 'A' ? 'ida' : 'vuelta') + (v[5] ? '' : ' · corto') + ' · ' + v[3];
    if(ed.variante && ed.variante[6] === v[6]) o.selected = true;
    sel.appendChild(o);
  }
}

function elegirVariante(cod){
  if(!ed || !cod) return;
  const v = (window.D_VARS || []).find(x => x[6] === parseInt(cod,10));
  if(!v) return;
  const g = gAct();
  if(g && !g.vars.some(function(x){ return x[6] === v[6]; })) g.vars.push(v);
  $('edVariante').value = '';
  pintarElegidos();
  dibujarEdicion();
  if(herramienta === 'suspender') dibujarParadasLinea();
  const pts = v[9].map(coordParada).filter(Boolean);
  if(pts.length) mapa.fitBounds(L.latLngBounds(pts), {padding:[40,40]});
}

function pintarHerramientas(){
  for(const h of ['recorrido','suspender','provisoria']){
    const b = $('h_' + h);
    if(b) b.setAttribute('aria-pressed', String(herramienta === h));
  }
  const ayuda = {
    recorrido: 'Tocá el mapa para ir trazando el recorrido provisorio.',
    suspender: 'Tocá las paradas de la línea que quedan sin servicio.',
    provisoria: 'Tocá el mapa donde se ubica una parada provisoria.'
  };
  $('edAyuda').textContent = herramienta ? ayuda[herramienta] : 'Elegí una herramienta para empezar.';
  if(herramienta === 'suspender'){ capaParadas.addTo(mapa); dibujarParadasLinea(); }
  else capaParadas.remove();
  $('map').style.cursor = herramienta ? 'crosshair' : '';
}

function usarHerramienta(h){
  herramienta = (herramienta === h) ? null : h;
  pintarHerramientas();
}

// Las paradas de las líneas del grupo activo: es el único grupo que se
// puede editar en cada momento.
function paradasDeLaSeleccion(){
  const out = [];
  const vistas = new Map();   // código de parada -> Set de sentidos
  const g = gAct();
  if(!g) return out;
  for(const v of g.vars){
    const s = v[4] || 'A';
    for(const c of v[9]){
      let ss = vistas.get(c);
      if(!ss){ ss = new Set(); vistas.set(c, ss); out.push(c); }
      ss.add(s);
    }
  }
  out.sentidos = vistas;
  return out;
}

function dibujarParadasLinea(){
  capaParadas.clearLayers();
  const g = gAct();
  if(!g || !g.vars.length) return;
  const paradas = paradasDeLaSeleccion();
  const dosSentidos = sentidosConTrazado().length > 1 ||
    (new Set(g.vars.map(function(v){ return v[4] || 'A'; })).size > 1);
  for(const c of paradas){
    const xy = coordParada(c);
    if(!xy) continue;
    const susp = g.suspendidas.indexOf(c) >= 0;
    const ss = paradas.sentidos.get(c);
    const soloB = dosSentidos && ss && ss.size === 1 && ss.has('B');
    const m = L.circleMarker(xy, susp
      ? {radius:7, color:'#B3403C', weight:2, fillColor:'#E8B4B2', fillOpacity:1, renderer}
      : {radius:5, color: soloB ? '#1E6FA8' : '#003580', weight:1.5,
         fillColor: soloB ? '#DCEAF5' : '#fff', fillOpacity:1, renderer});
    const etqSent = dosSentidos ? (ss.size > 1 ? ' · ambos sentidos' :
      (ss.has('B') ? ' · vuelta' : ' · ida')) : '';
    m.bindTooltip(esc(c + ' · ' + nombreParada(c) + etqSent + (susp ? ' (suspendida)' : '')), {direction:'top'});
    capaParadas.addLayer(m);
  }
}

function clicMapa(e){
  if(modo !== 'editor' || !ed || !herramienta) return;
  if(herramienta === 'recorrido'){
    const p = [+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)];
    const t = trazActual();
    t.v.push(p);
    ed.recorrido = recorridoPlano();
    dibujarEdicion();
    const idx = t.v.length - 1, sentido = gAct().dibujando, gEste = gAct();
    calleDelPunto(p).then(function(nombre){
      if(!ed || !gEste || gEste.traz[sentido].v.length <= idx) return;
      const cc = gEste.traz[sentido].calles;
      if(nombre && cc[cc.length - 1] !== nombre) cc.push(nombre);
      proponerRecorrido(sentido);
    });
  }else if(herramienta === 'provisoria'){
    const g = gAct(); if(!g) return;
    const punto = [+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)];
    const sugerida = esquinaCercana(punto);
    const nombre = window.prompt(
      'Referencia de la parada provisoria (esquina o altura).\nSe propone la esquina más cercana; se puede cambiar:',
      sugerida);
    if(nombre === null) return;
    g.provisorias.push({lat:punto[0], lon:punto[1], nombre:(nombre.trim() || sugerida || 'sin referencia')});
    dibujarEdicion();
  }else if(herramienta === 'suspender'){
    const g = gAct();
    if(!g || !g.vars.length){ aviso('Elegí primero al menos un recorrido', 'err'); return; }
    const pt = mapa.latLngToContainerPoint(e.latlng);
    let best = null, bestD = 22;
    for(const c of paradasDeLaSeleccion()){
      const xy = coordParada(c); if(!xy) continue;
      const q = mapa.latLngToContainerPoint(xy);
      const dd = Math.hypot(q.x - pt.x, q.y - pt.y);
      if(dd < bestD){ bestD = dd; best = c; }
    }
    if(best === null) return;
    const i = g.suspendidas.indexOf(best);
    i >= 0 ? g.suspendidas.splice(i,1) : g.suspendidas.push(best);
    dibujarParadasLinea();
    dibujarEdicion();
  }
}


// Devuelve la esquina más cercana a un punto, para proponerla como referencia.
function esquinaCercana(p){
  let mejor = null, mejorD = 250*250;
  for(const q of (window.D_PARADAS || [])){
    const dx = (q[3]-p[1])*KX, dy = (q[2]-p[0])*KY;
    const d = dx*dx + dy*dy;
    if(d < mejorD){ mejorD = d; mejor = q; }
  }
  return mejor ? mejor[1] : '';
}

function dibujarEdicion(){
  capaEdicion.clearLayers();
  if(!ed) return;
  const g = gAct();
  const otros = ed.grupos.filter(function(x){ return x !== g; });

  // recorridos de referencia (las líneas habituales) de todos los grupos
  const todasVars = ed.grupos.reduce(function(acc, gr){ return acc.concat(gr.vars); }, []);
  const muchos = todasVars.length > 5;
  for(const v of todasVars){
    const t = trazaDe(v);
    const estilo = t.oficial
      ? {color:'#4a5568', weight: muchos ? 2.5 : 4, opacity: muchos ? .5 : .85, interactive:false}
      : {color:'#8a92a6', weight: muchos ? 1.5 : 2, opacity: muchos ? .35 : .55,
         dashArray:'3 6', interactive:false};
    for(const parte of t.partes) capaEdicion.addLayer(L.polyline(parte, estilo));
  }

  // el trazado de los otros grupos queda visible pero tenue, de fondo
  for(const og of otros){
    for(const s of ['A','B']){
      const t = og.traz[s];
      if(t.v.length < 2) continue;
      capaEdicion.addLayer(L.polyline(t.v, {color: s === 'A' ? '#c47f00' : '#1E6FA8',
        weight:3, opacity:.35, dashArray:'10 7', interactive:false}));
    }
    for(const p of og.provisorias)
      capaEdicion.addLayer(L.circleMarker([p.lat, p.lon], {radius:6, color:'#1E7A3C', weight:1.5,
        fillColor:'#7ED9A0', fillOpacity:.4, renderer, interactive:false}));
  }

  // el trazado del grupo activo, destacado
  if(g){
    for(const s of ['A','B']){
      const t = g.traz[s];
      if(t.v.length < 2 && !(t.v.length && s === g.dibujando)) continue;
      const activo = (s === g.dibujando);
      if(t.v.length > 1) capaEdicion.addLayer(L.polyline(t.v, {
        color: s === 'A' ? '#c47f00' : '#1E6FA8',
        weight: activo ? 5 : 4, opacity: activo ? 1 : .6,
        dashArray:'10 7', interactive:false}));
      for(const p of t.v)
        capaEdicion.addLayer(L.circleMarker(p, {radius: activo ? 4 : 3,
          color: s === 'A' ? '#6b4a00' : '#124e77', weight:2,
          fillColor:'#fff', fillOpacity: activo ? 1 : .6, renderer, interactive:false}));
    }
    for(const p of g.provisorias){
      const m = L.circleMarker([p.lat, p.lon], {radius:7, color:'#1E7A3C', weight:2, fillColor:'#7ED9A0', fillOpacity:1, renderer});
      m.bindTooltip(esc('Provisoria: ' + (p.nombre || 'sin referencia') + ' — tocar para corregir'), {direction:'top'});
      m.on('click', function(){
        const actual = p.nombre || esquinaCercana([p.lat, p.lon]);
        const nuevo = window.prompt(
          'Referencia de esta parada provisoria.\nBorrá el texto y aceptá para eliminar la parada:', actual);
        if(nuevo === null) return;
        if(!nuevo.trim()) g.provisorias.splice(g.provisorias.indexOf(p), 1);
        else p.nombre = nuevo.trim();
        dibujarEdicion();
      });
      capaEdicion.addLayer(m);
    }
  }

  const tA = g ? g.traz.A.v.length : 0, tB = g ? g.traz.B.v.length : 0;
  const totalSusp = ed.grupos.reduce(function(n2, gr){ return n2 + gr.suspendidas.length; }, 0);
  const totalProv = ed.grupos.reduce(function(n2, gr){ return n2 + gr.provisorias.length; }, 0);
  $('edResumen').innerHTML =
    '<span>ida: ' + tA + ' punto' + (tA===1?'':'s') + (tB ? ' · vuelta: ' + tB + ' punto' + (tB===1?'':'s') : '') + '</span>' +
    '<span>' + (g ? g.suspendidas.length : 0) + ' suspendidas' + (ed.grupos.length>1 ? ' (' + totalSusp + ' en total)' : '') + '</span>' +
    '<span>' + (g ? g.provisorias.length : 0) + ' provisorias' + (ed.grupos.length>1 ? ' (' + totalProv + ' en total)' : '') + '</span>';
}

function deshacerTrazo(){
  const g = gAct();
  if(!g) return;
  const t = trazActual();
  if(!t.v.length) return;
  t.v.pop();
  if(t.calles.length) t.calles.pop();
  ed.recorrido = recorridoPlano();
  proponerRecorrido(g.dibujando);
  dibujarEdicion();
}
function borrarTrazo(){
  if(!ed) return;
  const t = trazActual();
  t.v = []; t.calles = []; t.texto = '';
  ed.recorrido = [];
  $('edRecorrido').value = '';
  $('edRecorrido').dataset.tocado = '0';
  dibujarEdicion();
}

// Resumen de un solo grupo (recorrido, paradas, líneas), para el desglose
// del PDF/texto y para la reconstrucción al reeditar.
function resumenGrupo(g){
  const susp = g.suspendidas.map(function(c){
    const xy = coordParada(c);
    return xy ? {cod:c, nombre:nombreParada(c), lat:xy[0], lon:xy[1]} : {cod:c, nombre:nombreParada(c)};
  }).filter(function(p){ return p.lat != null; });
  const origs = [];
  for(const v of g.vars){
    const t = trazaDe(v);
    for(const parte of t.partes)
      if(parte.length > 1) origs.push(parte.map(function(p){ return [+p[0].toFixed(5), +p[1].toFixed(5)]; }));
  }
  const lineas = g.vars.map(function(v){ return v[0]; }).filter(function(x,i,a){ return a.indexOf(x)===i; });
  return {
    lineas: lineas,
    variantes: g.vars.map(function(v){ return v[6]; }),
    sentidoFiltro: g.sentidoFiltro,
    traz: {A: {v: g.traz.A.v, calles: g.traz.A.calles, texto: g.traz.A.texto, etiqueta: rotuloSentido(g, 'A')},
           B: {v: g.traz.B.v, calles: g.traz.B.calles, texto: g.traz.B.texto, etiqueta: rotuloSentido(g, 'B')}},
    recorridos: g.vars.map(function(v){
      return {linea:v[0], sentido:v[4], destino: destinoVariante(v) || v[3], descripcion: v[3],
              empresa: window.D_EMPRESAS ? (window.D_EMPRESAS[v[1]] || '') : ''};
    }),
    recorridos_originales: origs,
    paradas_suspendidas: susp,
    provisorias: g.provisorias
  };
}

// Arma el resumen del desvío entero, uniendo todos los grupos. El detalle
// por grupo queda en resumen.grupos, para el desglose línea por línea del
// PDF y del texto; lo demás son uniones, para que el visor público (que no
// distingue grupos) siga mostrando todo igual que antes.
function armarResumen(){
  const rGrupos = ed.grupos.map(resumenGrupo);
  const susp = [], vistas = new Set();
  for(const rg of rGrupos) for(const p of rg.paradas_suspendidas)
    if(!vistas.has(p.cod)){ vistas.add(p.cod); susp.push(p); }
  const origs = [];
  for(const rg of rGrupos) for(const o of rg.recorridos_originales) origs.push(o);
  const recorridos = [];
  for(const rg of rGrupos) for(const r of rg.recorridos) recorridos.push(r);
  const lineas = [];
  for(const rg of rGrupos) for(const l of rg.lineas) if(lineas.indexOf(l) < 0) lineas.push(l);
  let vertices = [];
  for(const rg of rGrupos){ if(rg.traz.A.v.length){ vertices = rg.traz.A.v; break; }
    if(rg.traz.B.v.length){ vertices = rg.traz.B.v; break; } }
  return {
    grupos: rGrupos,
    traz: ed.grupos.length === 1 ? rGrupos[0].traz : undefined,   // compatibilidad con lo anterior
    vertices: vertices,
    lineas: lineas,
    recorridos: recorridos,
    recorridos_originales: origs,
    recorrido_original: origs.length ? origs[0] : [],
    paradas_suspendidas: susp
  };
}

async function guardar(nuevoEstado){
  if(!ed) return;
  const lineasSel = [];
  for(const g of ed.grupos) for(const v of g.vars)
    if(lineasSel.indexOf(v[0]) < 0) lineasSel.push(v[0]);
  ed.linea = lineasSel.length ? lineasSel.join(', ') : $('edLinea').value.trim();
  ed.variantes = [];
  for(const g of ed.grupos) for(const v of g.vars) ed.variantes.push(v[6]);
  const gUnico = ed.grupos.length === 1 ? ed.grupos[0] : null;
  ed.sentido = null;
  if(gUnico){
    const sents = gUnico.vars.map(function(v){ return v[4] || 'A'; })
      .filter(function(x,i,arr){ return arr.indexOf(x) === i; });
    ed.sentido = (gUnico.sentidoFiltro === 'A' || gUnico.sentidoFiltro === 'B') ? gUnico.sentidoFiltro
               : (sents.length === 1 ? sents[0] : null);
  }
  ed.titulo = $('edTitulo').value.trim();
  ed.motivo = $('edMotivo').value.trim();
  const gAhora = gAct();
  if(gAhora){
    const campoRec = $('edRecorrido');
    trazActual().texto = campoRec.value.trim();
    trazActual().tocado = campoRec.dataset.tocado === '1';
  }
  // texto del recorrido: por grupo cuando hay más de uno, simple si hay solo uno
  if(ed.grupos.length > 1){
    ed.recorridoTexto = ed.grupos.map(function(g, i){
      const ls = g.vars.map(function(v){ return v[0]; }).filter(function(x,j,a){ return a.indexOf(x)===j; });
      const conTraz = sentidosConTrazado(g);
      const txt = conTraz.length > 1
        ? (rotuloSentido(g, 'A') + ': ' + (g.traz.A.texto || 's/d') + '  ·  ' + rotuloSentido(g, 'B') + ': ' + (g.traz.B.texto || 's/d'))
        : (g.traz[conTraz[0] || g.dibujando].texto || 's/d');
      return (ls.length ? ls.join(', ') : 'Grupo ' + (i+1)) + ': ' + txt;
    }).join('   |   ');
  }else if(gUnico){
    const conTraz = sentidosConTrazado(gUnico);
    ed.recorridoTexto = conTraz.length > 1
      ? (rotuloSentido(gUnico, 'A') + ': ' + (gUnico.traz.A.texto || 's/d') + '  ·  ' + rotuloSentido(gUnico, 'B') + ': ' + (gUnico.traz.B.texto || 's/d'))
      : (gUnico.traz[conTraz[0] || gUnico.dibujando].texto || '');
  }else ed.recorridoTexto = '';
  ed.principal = $('edPrincipal').value.trim();
  ed.entre = $('edEntre').value.trim();
  ed.observaciones = $('edObs').value.trim();
  const fd = textoAfecha($('edDesde').value);
  const fh = textoAfecha($('edHasta').value);
  if(fd === undefined){ aviso('Revisá la fecha "Desde": va como 05/09/2026 14:30', 'err'); return; }
  if(fh === undefined){ aviso('Revisá la fecha "Hasta": va como 05/09/2026 14:30', 'err'); return; }
  ed.desde = fd; ed.hasta = fh;
  if(!ed.linea){ aviso('Elegí al menos una línea afectada', 'err'); return; }
  if(!ed.titulo){ aviso('Falta el título del desvío', 'err'); return; }
  const partes = [];
  let totalSuspendidas = 0;
  for(const g of ed.grupos){
    for(const s of sentidosConTrazado(g)) partes.push(g.traz[s].v);
    totalSuspendidas += g.suspendidas.length;
  }
  ed.recorrido = partes.length > 1 ? partes : (partes[0] || []);
  const hayTrazado = partes.length > 0;
  if(nuevoEstado === 'activo' && !hayTrazado && !totalSuspendidas){
    aviso('Para publicar, trazá el recorrido provisorio o marcá al menos una parada suspendida', 'err');
    return;
  }
  const resumen = armarResumen();
  const provisoriasTodas = [];
  for(const g of ed.grupos) for(const p of g.provisorias) provisoriasTodas.push(p);
  const fila = {
    linea: ed.linea, lineas: lineasSel, variantes: ed.variantes, sentido: ed.sentido,
    titulo: ed.titulo, motivo: ed.motivo, observaciones: ed.observaciones,
    principal: ed.principal, entre: ed.entre, recorrido_texto: ed.recorridoTexto,
    estado: nuevoEstado || ed.estado,
    desde: ed.desde, hasta: ed.hasta,
    recorrido: ed.recorrido,
    paradas_suspendidas: resumen.paradas_suspendidas.map(function(p){ return p.cod; }),
    paradas_provisorias: provisoriasTodas,
    resumen: resumen
  };
  try{
    let res;
    if(ed.id) res = await sb.from('desvios').update(fila).eq('id', ed.id).select().single();
    else res = await sb.from('desvios').insert(fila).select().single();
    if(res.error) throw res.error;
    ed.id = res.data.id; ed.estado = res.data.estado;
    aviso(nuevoEstado === 'activo' ? 'Desvío publicado: ya lo ven todos' :
          nuevoEstado === 'finalizado' ? 'Desvío finalizado' : 'Borrador guardado', 'ok');
    await cargarDesvios();
    if(nuevoEstado === 'activo' || nuevoEstado === 'finalizado') cerrarEditor();
  }catch(err){
    aviso('No se pudo guardar: ' + err.message, 'err');
  }
}

async function eliminar(){
  if(!ed || !ed.id) { cerrarEditor(); return; }
  if(!confirm('¿Eliminar este desvío definitivamente?')) return;
  const { error } = await sb.from('desvios').delete().eq('id', ed.id);
  if(error){ aviso('No se pudo eliminar: ' + error.message, 'err'); return; }
  aviso('Desvío eliminado', 'ok');
  cerrarEditor();
  await cargarDesvios();
}

/* ================= EXPEDIENTE: ESQUINAS Y SENTIDO REAL =================
   Cada trazado del desvío se nombra por las esquinas del corte:
   "Desde Paullier hacia Domingo Aramburú". Las esquinas salen del campo
   "Entre" y del callejero local (datos/calles.js), sin servicios externos. */
const EXP_ABREV = {dr:'doctor', dra:'doctora', gral:'general', av:'avenida', avda:'avenida',
  bv:'bulevar', bvar:'bulevar', bvr:'bulevar', cno:'camino', pte:'presidente', ing:'ingeniero',
  cnel:'coronel', tte:'teniente', pje:'pasaje', psje:'pasaje', rbla:'rambla', arq:'arquitecto',
  prof:'profesor', mtro:'maestro', sta:'santa', sto:'santo', gdor:'gobernador', brig:'brigadier',
  cap:'capitan', cmte:'comandante', mons:'monsenor', pbro:'presbitero', esc:'escribano',
  cdte:'comandante', gob:'gobernador', mcal:'mariscal', alte:'almirante', sgto:'sargento', nal:'nacional'};
const EXP_VACIAS = new Set(['avenida','bulevar','camino','calle','doctor','doctora','general','presidente',
  'ingeniero','coronel','teniente','pasaje','rambla','arquitecto','profesor','maestro','gobernador',
  'brigadier','capitan','comandante','monsenor','presbitero','escribano','mariscal','almirante','sargento',
  'de','del','la','las','los','el','y','e','ruta','nacional','perimetral','esq','esquina','entre','a','al']);
const EXP_NUM = ['cero','uno','dos','tres','cuatro','cinco','seis','siete','ocho','nueve','diez','once','doce',
  'trece','catorce','quince','dieciseis','diecisiete','dieciocho','diecinueve','veinte','veintiuno',
  'veintidos','veintitres','veinticuatro','veinticinco','veintiseis','veintisiete','veintiocho','veintinueve','treinta'];

function expTokens(nombre){
  let s = sinAcentos(nombre).replace(/[.]/g, ' ').replace(/[^a-z0-9ñ ]+/g, ' ');
  s = s.replace(/\btreinta y (uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve)\b/g,
    function(m, u){ return String(30 + EXP_NUM.indexOf(u)); });
  const out = [];
  for(let t of s.split(/\s+/)){
    if(!t) continue;
    if(EXP_ABREV[t]) t = EXP_ABREV[t];
    const n = EXP_NUM.indexOf(t);
    if(n > 0) t = String(n);
    if(EXP_VACIAS.has(t)) continue;
    out.push(t);
  }
  return out;
}
function expTokenIgual(q, n){
  if(q === n) return true;
  if(/^\d+$/.test(q) || /^\d+$/.test(n)) return false;
  if(q.length <= 2) return n.indexOf(q) === 0;          // iniciales: "J." = Juan
  if(n.length <= 2) return q.indexOf(n) === 0;
  return q.length >= 4 && n.length >= 4 && (n.indexOf(q) === 0 || q.indexOf(n) === 0);
}
// cuántas palabras del pedido aparecen en el nombre (cada una una sola vez)
function expCoinciden(qt, nt){
  const usadas = new Set(); let k = 0;
  for(const q of qt){
    for(let i = 0; i < nt.length; i++){
      if(!usadas.has(i) && expTokenIgual(q, nt[i])){ usadas.add(i); k++; break; }
    }
  }
  return k;
}
let EXP_TOK_N = null;
const EXP_CACHE_IDS = new Map();
// Ids de CALLES_N que corresponden a un nombre escrito a mano.
// estricto: todas las palabras; si no hay ninguna, se acepta la mitad
// siempre que coincida la última (suele ser el apellido).
function expIdsCalle(nombre){
  if(typeof CALLES_N === 'undefined') return new Set();
  const clave = String(nombre || '').trim().toLowerCase();
  if(EXP_CACHE_IDS.has(clave)) return EXP_CACHE_IDS.get(clave);
  if(!EXP_TOK_N) EXP_TOK_N = CALLES_N.map(expTokens);
  const qt = expTokens(nombre);
  const ids = new Set();
  if(qt.length){
    for(let i = 0; i < EXP_TOK_N.length; i++)
      if(EXP_TOK_N[i].length && expCoinciden(qt, EXP_TOK_N[i]) === qt.length) ids.add(i);
    if(!ids.size && qt.length > 1){
      const ult = qt[qt.length-1];
      for(let i = 0; i < EXP_TOK_N.length; i++){
        const nt = EXP_TOK_N[i];
        if(!nt.length || !nt.some(function(n){ return expTokenIgual(ult, n); })) continue;
        if(expCoinciden(qt, nt) * 2 >= qt.length) ids.add(i);
      }
    }
  }
  EXP_CACHE_IDS.set(clave, ids);
  return ids;
}
function expDist(a, b){ const dx = (a[1]-b[1])*KX, dy = (a[0]-b[0])*KY; return Math.sqrt(dx*dx + dy*dy); }

// Cruce entre dos calles, el más cercano al punto de referencia.
function expCruce(calle1, calle2, ref, maxM){
  if(typeof CRUCES === 'undefined') return null;
  const a = expIdsCalle(calle1), b = expIdsCalle(calle2);
  if(!a.size || !b.size) return null;
  let mejor = null, dm = Infinity;
  for(const c of CRUCES){
    let ta = false, tb = false;
    for(let k = 2; k < c.length; k++){ if(a.has(c[k])) ta = true; if(b.has(c[k])) tb = true; }
    if(!ta || !tb) continue;
    const d = ref ? expDist([c[0], c[1]], ref) : 0;
    if(d < dm){ dm = d; mejor = c; }
  }
  if(!mejor || dm > (maxM || 2500)) return null;
  return [mejor[0], mejor[1]];
}

// "Paullier - Domingo Aramburú", "Luis de la Peña y Sagastume", "Cnel. Raíz"
function expPartesEntre(entre){
  const out = [];
  for(const p of String(entre || '').split(/\s+-\s+|\s*[–—\/,;]\s*/)){
    const t = p.trim();
    if(!t) continue;
    if(/\sy\s/i.test(t) && !expIdsCalle(t).size){
      for(const q of t.split(/\s+y\s+/i)) if(q.trim()) out.push(q.trim());
    }else out.push(t);
  }
  return out;
}

function expEsquinas(d, ref){
  const principal = d.principal || d.titulo || '';
  const res = [];
  for(const nom of expPartesEntre(d.entre)){
    const ll = expCruce(principal, nom, ref);
    if(ll && !res.some(function(e){ return expDist(e.ll, ll) < 25; })) res.push({nombre: nom, ll: ll});
  }
  return res;
}

// Nombre lindo para una calle del callejero: "DR DOMINGO ARAMBURU" -> "Dr. Domingo Aramburu"
function expLindo(s){
  return String(s || '').toLowerCase().replace(/(^|\s)(\S)/g, function(m, a, b){ return a + b.toUpperCase(); })
    .replace(/\b(Dr|Gral|Av|Bv|Cno|Pte|Ing|Cnel|Psje|Rbla|Arq|Prof|Mons)\b/g, '$1.')
    .replace(/\b(De|Del|La|Las|Los|Y)\b/g, function(m){ return m.toLowerCase(); });
}
// Esquina de la calle principal más cercana a un punto (para cuando "Entre"
// no alcanza para ubicar los dos extremos)
function expEsquinaCercana(principal, p, maxM){
  if(typeof CRUCES === 'undefined') return null;
  const a = expIdsCalle(principal);
  if(!a.size) return null;
  let mejor = null, dm = Infinity, otro = null;
  for(const c of CRUCES){
    let ta = false, ob = null;
    for(let k = 2; k < c.length; k++){ if(a.has(c[k])) ta = true; else ob = c[k]; }
    if(!ta || ob == null) continue;
    const d = expDist([c[0], c[1]], p);
    if(d < dm){ dm = d; mejor = c; otro = ob; }
  }
  if(!mejor || dm > (maxM || 250)) return null;
  return {nombre: expLindo(CALLES_N[otro]), ll: [mejor[0], mejor[1]]};
}

// distancia mínima (m) de un punto a una variante
function expDistVariante(partes, p){
  let m = Infinity;
  for(const pts of partes)
    for(let i = 0; i < pts.length-1; i++){
      const d = distTramo(p[0], p[1], pts[i], pts[i+1]);
      if(d < m) m = d;
    }
  return Math.sqrt(m);
}

function expLargo(v){ let m = 0; for(let i = 1; i < v.length; i++) m += expDist(v[i-1], v[i]); return m; }

// Metros de cada calle del recorrido alternativo. Se reparte el trazado entre
// las calles (en el orden en que figuran) según a cuál queda más cerca cada
// tramo, usando cruces y rótulos del callejero.
function expMetrosPorCalle(v, calles){
  const total = expLargo(v);
  if(!calles || !calles.length) return {total: total, calles: []};
  if(calles.length === 1 || typeof CRUCES === 'undefined') return {total: total, calles: calles.map(function(c, i){ return {calle: c, m: i ? 0 : total}; })};
  // puntos del callejero de cada calle, solo cerca del trazado
  let la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
  for(const p of v){ la0 = Math.min(la0, p[0]); la1 = Math.max(la1, p[0]); lo0 = Math.min(lo0, p[1]); lo1 = Math.max(lo1, p[1]); }
  la0 -= .004; la1 += .004; lo0 -= .005; lo1 += .005;
  const dentro = function(a, b){ return a >= la0 && a <= la1 && b >= lo0 && b <= lo1; };
  const pts = calles.map(function(c){
    const ids = expIdsCalle(c), out = [];
    if(!ids.size) return out;
    for(const x of CRUCES){ if(!dentro(x[0], x[1])) continue;
      for(let k = 2; k < x.length; k++) if(ids.has(x[k])){ out.push([x[0], x[1]]); break; } }
    for(const x of CALLES) if(ids.has(x[0]) && dentro(x[1], x[2])) out.push([x[1], x[2]]);
    return out;
  });
  // muestras cada ~20 m
  const mues = [];
  for(let i = 1; i < v.length; i++){
    const L2 = expDist(v[i-1], v[i]), n = Math.max(1, Math.round(L2 / 20));
    for(let k = 0; k < n; k++){
      const t = (k + .5) / n;
      mues.push({p: [v[i-1][0] + (v[i][0]-v[i-1][0])*t, v[i-1][1] + (v[i][1]-v[i-1][1])*t], m: L2 / n});
    }
  }
  const K = calles.length, N = mues.length;
  const costo = function(i, k){
    if(!pts[k].length) return 60;
    let m = Infinity;
    for(const q of pts[k]){ const d = expDist(mues[i].p, q); if(d < m) m = d; }
    return Math.min(m, 300);
  };
  // programación dinámica: cada muestra a una calle, sin volver atrás
  const C = [], P = [];
  for(let i = 0; i < N; i++){
    C.push(new Array(K).fill(Infinity)); P.push(new Array(K).fill(0));
    for(let k = 0; k < K; k++){
      const c = costo(i, k);
      if(i === 0){ if(k === 0) C[i][k] = c; continue; }
      const sigue = C[i-1][k], salta = k ? C[i-1][k-1] : Infinity;
      if(sigue <= salta){ C[i][k] = sigue + c; P[i][k] = k; }
      else { C[i][k] = salta + c; P[i][k] = k-1; }
    }
  }
  const m = new Array(K).fill(0);
  if(N){
    let k = K - 1;
    if(!isFinite(C[N-1][k])){ k = 0; for(let j = 1; j < K; j++) if(C[N-1][j] < C[N-1][k]) k = j; }
    for(let i = N-1; i >= 0; i--){ m[k] += mues[i].m; k = P[i][k]; }
  }
  return {total: total, calles: calles.map(function(c, i){ return {calle: c, m: m[i]}; })};
}

let EXP_VAR_POR_COD = null;
function expVariante(cod){
  if(!EXP_VAR_POR_COD){
    EXP_VAR_POR_COD = new Map();
    for(const v of (window.D_VARS || [])) EXP_VAR_POR_COD.set(v[6], v);
  }
  return EXP_VAR_POR_COD.get(cod) || null;
}

// Grupos tal como están guardados (los desvíos viejos tienen uno solo, sin "grupos")
function expGruposGuardados(d){
  const r = d.resumen || {};
  if(r.grupos && r.grupos.length) return r.grupos;
  return [{
    lineas: (d.lineas && d.lineas.length) ? d.lineas : (d.linea ? String(d.linea).split(/\s*,\s*/) : []),
    variantes: d.variantes || [],
    traz: r.traz || trazDesde(d),
    paradas_suspendidas: r.paradas_suspendidas || [],
    provisorias: d.paradas_provisorias || []
  }];
}

function expListaY(xs){
  if(xs.length <= 1) return xs.join('');
  return xs.slice(0, -1).join(', ') + ' y ' + xs[xs.length-1];
}

// Arma las alteraciones del desvío: una por cada trazado (grupo y sentido),
// con sus líneas, sus paradas y el nombre por esquinas.
function expAlteraciones(d){
  const grupos = expGruposGuardados(d);
  // punto de referencia: el centro de todo lo dibujado
  const todos = [];
  for(const g of grupos){
    for(const s of ['A','B']) for(const p of ((g.traz && g.traz[s] && g.traz[s].v) || [])) todos.push(p);
    for(const p of (g.paradas_suspendidas || [])) if(p.lat != null) todos.push([p.lat, p.lon]);
  }
  let ref = null;
  if(todos.length){
    let a = 0, b = 0; for(const p of todos){ a += p[0]; b += p[1]; }
    ref = [a / todos.length, b / todos.length];
  }
  const esquinas = ref ? expEsquinas(d, ref) : [];
  const principal = d.principal || d.titulo || '';
  const alts = [];
  grupos.forEach(function(g, gi){
    const vars = (g.variantes || []).map(expVariante).filter(Boolean);
    const conTraz = ['A','B'].filter(function(s){ return g.traz && g.traz[s] && g.traz[s].v && g.traz[s].v.length > 1; });
    const sentidos = conTraz.length ? conTraz : [null];
    for(const s of sentidos){
      const tr = s ? g.traz[s] : null;
      // líneas de este trazado: las de su sentido; con un solo trazado, todas
      let vs = vars;
      if(s && conTraz.length > 1) vs = vars.filter(function(v){ return (v[4] || 'A') === s; });
      if(!vs.length) vs = vars;
      // nombre por esquinas: la más cercana al comienzo del trazado es "desde"
      let desde = null, hacia = null;
      if(tr){
        const ini = tr.v[0], fin = tr.v[tr.v.length-1];
        if(esquinas.length >= 2){
          let mejor = null;
          for(let i = 0; i < esquinas.length; i++) for(let j = 0; j < esquinas.length; j++){
            if(i === j) continue;
            const c = expDist(ini, esquinas[i].ll) + expDist(fin, esquinas[j].ll);
            if(!mejor || c < mejor.c) mejor = {c: c, i: i, j: j};
          }
          desde = esquinas[mejor.i]; hacia = esquinas[mejor.j];
        }else{
          const eIni = expEsquinaCercana(principal, ini, 400), eFin = expEsquinaCercana(principal, fin, 400);
          if(esquinas.length === 1){
            const e = esquinas[0];
            if(expDist(ini, e.ll) <= expDist(fin, e.ll)){ desde = e; hacia = eFin; }
            else { hacia = e; desde = eIni; }
          }else{ desde = eIni; hacia = eFin; }
          if(desde && hacia && desde.nombre === hacia.nombre) hacia = null;
        }
      }
      // tramo de cada variante según por qué esquinas pasa
      const porVar = vs.map(function(v){
        let tramo = null;
        if(desde && hacia){
          const partes = trazaDe(v).partes;
          const pa = expDistVariante(partes, desde.ll) <= 60, pb = expDistVariante(partes, hacia.ll) <= 60;
          tramo = (pa && pb) ? 'completo' : pa ? 'inicial' : pb ? 'final' : 'parcial';
        }
        return {v: v, tramo: tramo};
      });
      const lineas = [];
      for(const x of vs) if(lineas.indexOf(x[0]) < 0) lineas.push(x[0]);
      if(!lineas.length) for(const l of (g.lineas || [])) lineas.push(l);
      // paradas suspendidas que usan estas variantes (las de otro sentido quedan en su pestaña)
      const codsVars = new Set(); for(const v of vs) for(const c of v[9]) codsVars.add(c);
      let susp = (g.paradas_suspendidas || []).filter(function(p){ return p.lat != null; });
      if(sentidos.length > 1){
        const propias = susp.filter(function(p){ return codsVars.has(p.cod); });
        if(propias.length || !susp.length) susp = propias;
      }
      let prov = (g.provisorias || []).slice();
      if(sentidos.length > 1 && tr){
        const otro = g.traz[s === 'A' ? 'B' : 'A'].v;
        prov = prov.filter(function(p){
          const q = [p.lat, p.lon];
          return expDistVariante([tr.v], q) <= expDistVariante([otro], q) + 1;
        });
      }
      const tramos = porVar.map(function(x){ return x.tramo; }).filter(Boolean);
      const tramoUnico = tramos.length && tramos.every(function(t){ return t === tramos[0]; }) ? tramos[0] : null;
      alts.push({
        grupo: gi, sentido: s, traza: tr ? tr.v : [], calles: tr ? (tr.calles || []) : [],
        textoRecorrido: tr ? (tr.texto || '') : '', etiqueta: tr ? (tr.etiqueta || '') : '',
        variantes: porVar, lineas: lineas, susp: susp, prov: prov,
        desde: desde, hacia: hacia, tramo: tramoUnico
      });
    }
  });
  return {alts: alts, esquinas: esquinas, ref: ref};
}

function expDireccion(a){
  if(a.desde && a.hacia) return 'Desde ' + a.desde.nombre + ' hacia ' + a.hacia.nombre;
  if(a.hacia) return 'Hacia ' + a.hacia.nombre;
  if(a.desde) return 'Desde ' + a.desde.nombre;
  if(a.etiqueta && !/^(Ida|Vuelta)$/.test(a.etiqueta)) return a.etiqueta;
  return a.sentido ? 'Sentido ' + (a.sentido === 'A' ? 'ida' : 'vuelta') : 'Sin recorrido alternativo';
}
function expTituloAlt(a){
  return (a.lineas.length === 1 ? 'Línea ' : 'Líneas ') + expListaY(a.lineas) + ' · ' + expDireccion(a) +
    (a.tramo ? ' · tramo ' + a.tramo : '');
}

/* ================= EXPEDIENTE: PANTALLA ================= */
let EXP = null;                 // {d, info, alt}
const EXP_CAPAS = {habitual:true, paradas:false, supr:true, prov:true};
let capaExp = null, ctlExpLeyenda = null, ctlExpBotones = null;
const EXP_ROJO = '#D12F2B', EXP_NARANJA = '#EE8A00', EXP_GRIS = '#8792A6';

let callejeroPromesa = null;
function cargarCallejero(){
  if(typeof CRUCES !== 'undefined') return Promise.resolve();
  if(callejeroPromesa) return callejeroPromesa;
  callejeroPromesa = new Promise(function(resolve){
    callesPedidas = true;
    const s = document.createElement('script');
    s.src = 'datos/calles.js';
    s.onload = function(){ try{ dibujarNombresCalles(); }catch(e){} resolve(); };
    s.onerror = function(){ callejeroPromesa = null; resolve(); };   // sin callejero: se usan los rótulos guardados
    document.head.appendChild(s);
  });
  return callejeroPromesa;
}

function expEstadoVigencia(d){
  const ahora = Date.now();
  const a = d.desde ? new Date(d.desde).getTime() : null, b = d.hasta ? new Date(d.hasta).getTime() : null;
  if(d.estado === 'finalizado') return {t:'Finalizado', c:'fin'};
  if(d.estado === 'borrador') return {t:'Borrador', c:'fin'};
  if(a && ahora < a) return {t:'Programado', c:'prog'};
  if(b && ahora > b) return {t:'Vencido', c:'venc'};
  return {t:'Vigente', c:'vig'};
}

async function abrirExpediente(d){
  if(modo === 'editor') return;
  seleccionado = d;
  const mismo = EXP && EXP.d.id === d.id;
  EXP = {d: d, info: null, alt: mismo ? EXP.alt : 0};
  document.body.classList.add('expediente');
  $('panelExp').innerHTML = '<div class="vacio">Armando el expediente…</div>';
  $('expCab').innerHTML = ''; $('expTabs').innerHTML = ''; $('expCapas').innerHTML = '';
  capaDesvios.clearLayers();
  setTimeout(function(){ mapa.invalidateSize(); }, 0);
  try{ await Promise.all([cargarBase(), cargarCallejero()]); }
  catch(err){ aviso(err.message, 'err'); }
  if(!EXP || EXP.d.id !== d.id) return;            // se cerró mientras cargaba
  EXP.info = expAlteraciones(d);
  if(EXP.alt >= EXP.info.alts.length) EXP.alt = 0;
  pintarExpediente();
  dibujarExpediente(true);
  if(window.innerWidth <= 820) $('zonaMapa').scrollIntoView({behavior:'smooth', block:'nearest'});
}

function cerrarExpediente(sinRedibujar){
  if(!EXP && !document.body.classList.contains('expediente')) return;
  EXP = null;
  seleccionado = null;
  document.body.classList.remove('expediente');
  if(capaExp) capaExp.clearLayers();
  if(ctlExpBotones){ ctlExpBotones.remove(); ctlExpBotones = null; }
  setTimeout(function(){ mapa.invalidateSize(); }, 0);
  if(!sinRedibujar){ pintarLista(); dibujarDesvios(); }
}

// Al refrescar la lista cada 45 s: si el desvío abierto cambió, se actualiza sin mover el mapa
function refrescarExpediente(){
  if(!EXP || !EXP.info) return;
  const nd = desvios.find(function(x){ return x.id === EXP.d.id; });
  if(!nd){ cerrarExpediente(); return; }
  if(nd.actualizado_en === EXP.d.actualizado_en && nd.estado === EXP.d.estado) return;
  EXP.d = nd; seleccionado = nd;
  EXP.info = expAlteraciones(nd);
  if(EXP.alt >= EXP.info.alts.length) EXP.alt = 0;
  pintarExpediente();
  dibujarExpediente(false);
}

function expEl(tag, cls, txt){
  const e = document.createElement(tag);
  if(cls) e.className = cls;
  if(txt != null) e.textContent = txt;
  return e;
}
function expDato(rotulo, valor, extra){
  const c = expEl('div', 'expDato');
  c.appendChild(expEl('span', 'r', rotulo));
  const v = expEl('b', null, valor || '—');
  c.appendChild(v);
  if(extra) c.appendChild(extra);
  return c;
}
function expMetros(m){ return m >= 1000 ? (m/1000).toFixed(1).replace('.', ',') + ' km' : Math.round(m / 10) * 10 + ' m'; }

function pintarExpediente(){
  if(!EXP || !EXP.info) return;
  const d = EXP.d, info = EXP.info, a = info.alts[EXP.alt];

  // ---- cabecera ----
  const cab = $('expCab');
  cab.innerHTML = '';
  const tit = expEl('div', 'expTit');
  tit.appendChild(expEl('span', 'expSobre', 'Expediente de desvío'));
  const vig = expEstadoVigencia(d);
  tit.appendChild(expEl('span', 'expEstado ' + vig.c, vig.t));
  const cerrar = expEl('button', 'expCerrar', '✕ Cerrar');
  cerrar.title = 'Volver a la lista de desvíos';
  cerrar.onclick = function(){ cerrarExpediente(); };
  tit.appendChild(cerrar);
  cab.appendChild(tit);
  const datos = expEl('div', 'expDatos');
  datos.appendChild(expDato('Calle principal', d.principal || d.titulo));
  datos.appendChild(expDato('Vigencia', (d.desde ? fechaAtexto(d.desde) : 'a confirmar') +
    (d.hasta ? '  →  ' + fechaAtexto(d.hasta) : '  →  hasta nuevo aviso')));
  datos.appendChild(expDato('Motivo', d.motivo));
  datos.appendChild(expDato('Alteraciones', String(info.alts.length)));
  const esq = info.esquinas.map(function(e){ return e.nombre; });
  datos.appendChild(expDato('Punto de obstrucción',
    esq.length >= 2 ? 'Entre ' + expListaY(esq) : (d.entre ? (esq.length ? 'Esquina ' : 'Entre ') + d.entre : 'Sin indicar')));
  cab.appendChild(datos);

  // ---- pestañas: una por alteración ----
  const tabs = $('expTabs');
  tabs.innerHTML = '';
  info.alts.forEach(function(x, i){
    const b = expEl('button', 'expTab' + (i === EXP.alt ? ' on' : ''));
    b.appendChild(expEl('b', null, (x.lineas.length === 1 ? 'Línea ' : 'Líneas ') + expListaY(x.lineas)));
    b.appendChild(expEl('span', null, expDireccion(x) + (x.tramo ? ' · tramo ' + x.tramo : '')));
    b.title = expTituloAlt(x);
    b.onclick = function(){ EXP.alt = i; pintarExpediente(); dibujarExpediente(true); };
    tabs.appendChild(b);
  });
  tabs.style.display = info.alts.length > 1 ? '' : 'none';

  // ---- botones de capas ----
  const capas = $('expCapas');
  capas.innerHTML = '';
  [['habitual','Recorridos habituales'], ['paradas','Paradas habituales'],
   ['supr','Paradas suprimidas (' + a.susp.length + ')'], ['prov','Paradas provisorias (' + a.prov.length + ')']]
  .forEach(function(par){
    const b = expEl('button', 'expCapa c-' + par[0], par[1]);
    b.setAttribute('aria-pressed', EXP_CAPAS[par[0]] ? 'true' : 'false');
    b.onclick = function(){ EXP_CAPAS[par[0]] = !EXP_CAPAS[par[0]]; pintarExpediente(); dibujarExpediente(false); };
    capas.appendChild(b);
  });

  // ---- panel lateral ----
  const p = $('panelExp');
  p.innerHTML = '';
  const volver = expEl('button', 'expVolver', '← Todos los desvíos');
  volver.onclick = function(){ cerrarExpediente(); };
  p.appendChild(volver);

  // Alteración
  let caja = expEl('div', 'expCaja');
  caja.appendChild(expEl('h3', null, 'Alteración' + (info.alts.length > 1 ? ' ' + (EXP.alt + 1) + ' de ' + info.alts.length : '')));
  const chips = expEl('div', 'expChips');
  for(const l of a.lineas) chips.appendChild(expEl('span', 'expLin', l));
  caja.appendChild(chips);
  caja.appendChild(expEl('div', 'expDir', expDireccion(a)));
  caja.appendChild(expEl('div', 'expSub', 'Sobre ' + (d.principal || d.titulo) + (a.tramo ? ' · tramo ' + a.tramo : '')));
  p.appendChild(caja);

  // Recorrido alternativo, con metros por calle
  caja = expEl('div', 'expCaja');
  caja.appendChild(expEl('h3', null, 'Recorrido alternativo'));
  if(a.traza.length > 1){
    const mc = expMetrosPorCalle(a.traza, a.calles);
    if(mc.calles.length){
      const ol = expEl('ol', 'expCalles');
      for(const c of mc.calles){
        const li = expEl('li');
        li.appendChild(expEl('span', null, c.calle));
        if(mc.calles.length > 1 && c.m > 0) li.appendChild(expEl('em', null, expMetros(c.m)));
        ol.appendChild(li);
      }
      caja.appendChild(ol);
    }else if(a.textoRecorrido) caja.appendChild(expEl('p', 'expTexto', a.textoRecorrido));
    caja.appendChild(expEl('div', 'expTotal', 'Extensión del desvío: ' + expMetros(mc.total)));
  }else caja.appendChild(expEl('p', 'expTexto', a.textoRecorrido || 'No se trazó un recorrido alternativo para esta alteración.'));
  p.appendChild(caja);

  // Paradas
  caja = expEl('div', 'expCaja');
  caja.appendChild(expEl('h3', null, 'Paradas del desvío'));
  const filaPar = function(rotulo, cls, lista, txt){
    caja.appendChild(expEl('div', 'expSubt ' + cls, rotulo + ' (' + lista.length + ')'));
    if(!lista.length){ caja.appendChild(expEl('div', 'expNada', cls === 'supr' ? 'No se suspenden paradas.' : 'No se habilitan paradas provisorias.')); return; }
    const ul = expEl('ul', 'expParadas ' + cls);
    for(const x of lista){
      const li = expEl('li');
      const t = txt(x);
      if(t[0]) li.appendChild(expEl('b', null, t[0]));
      li.appendChild(expEl('span', null, t[1]));
      li.onclick = function(){ if(x.lat != null) mapa.setView([x.lat, x.lon], Math.max(mapa.getZoom(), 17)); };
      ul.appendChild(li);
    }
    caja.appendChild(ul);
  };
  filaPar('Suprimidas', 'supr', a.susp, function(x){ return [String(x.cod), x.nombre || nombreParada(x.cod)]; });
  filaPar('Provisorias', 'prov', a.prov, function(x){ return ['', x.nombre || 'Sin referencia']; });
  p.appendChild(caja);

  // Variantes cubiertas
  caja = expEl('div', 'expCaja');
  caja.appendChild(expEl('h3', null, 'Variantes cubiertas (' + a.variantes.length + ')'));
  if(!a.variantes.length) caja.appendChild(expEl('div', 'expNada', 'Sin variantes asociadas.'));
  const ulv = expEl('ul', 'expVars');
  for(const x of a.variantes){
    const li = expEl('li');
    li.appendChild(expEl('span', 'expLin', x.v[0]));
    const t = expEl('div', 'expVarTxt');
    t.appendChild(expEl('b', null, 'Hacia ' + (destinoVariante(x.v) || destLindo(x.v[3] || ''))));
    t.appendChild(expEl('span', null, x.v[3] || ''));
    li.appendChild(t);
    if(x.tramo) li.appendChild(expEl('span', 'expTramo t-' + x.tramo, x.tramo));
    ulv.appendChild(li);
  }
  caja.appendChild(ulv);
  p.appendChild(caja);

  if(d.observaciones){
    caja = expEl('div', 'expCaja');
    caja.appendChild(expEl('h3', null, 'Observaciones'));
    caja.appendChild(expEl('p', 'expTexto', d.observaciones));
    p.appendChild(caja);
  }

  // Acciones
  const acc = expEl('div', 'expAcc');
  const bPdf = expEl('button', 'chip primario', 'Descargar comunicado (PDF)');
  bPdf.onclick = function(){ generarPDF(d); };
  acc.appendChild(bPdf);
  if(esEditor){
    const bEd = expEl('button', 'chip', 'Editar');
    bEd.onclick = function(){ const x = EXP.d; cerrarExpediente(true); editarDesvio(x); };
    acc.appendChild(bEd);
    const bCo = expEl('button', 'chip', 'Correo');
    bCo.onclick = function(){ enviarPorCorreo(d); };
    acc.appendChild(bCo);
    const bCp = expEl('button', 'chip', 'Copiar texto');
    bCp.onclick = function(){ copiarTexto(d); };
    acc.appendChild(bCp);
  }
  p.appendChild(acc);
  const as = document.querySelector('aside');
  if(as) as.scrollTop = 0;
}

function expFlechas(v){
  // una flecha cada ~120 m, para que se vea hacia dónde circula
  const out = [];
  let acum = 60;
  for(let i = 1; i < v.length; i++){
    const L2 = expDist(v[i-1], v[i]);
    let pos = acum;
    while(pos < L2){
      const t = pos / L2;
      const ang = Math.atan2(-(v[i][0]-v[i-1][0])*KY, (v[i][1]-v[i-1][1])*KX) * 180 / Math.PI;
      out.push({ll: [v[i-1][0] + (v[i][0]-v[i-1][0])*t, v[i-1][1] + (v[i][1]-v[i-1][1])*t], ang: ang});
      pos += 120;
    }
    acum = pos - L2;
  }
  return out;
}

function expLimites(cual){
  if(!EXP || !EXP.info) return null;
  const a = EXP.info.alts[EXP.alt], pts = [];
  if(cual !== 'paradas') for(const p of a.traza) pts.push(p);
  if(cual !== 'desvio'){
    for(const x of a.susp) pts.push([x.lat, x.lon]);
    for(const x of a.prov) if(x.lat != null) pts.push([x.lat, x.lon]);
  }
  if(!pts.length) for(const e of EXP.info.esquinas) pts.push(e.ll);
  return pts.length ? L.latLngBounds(pts) : null;
}
function expObstruccion(){
  const a = EXP.info.alts[EXP.alt];
  if(a.desde && a.hacia) return [a.desde.ll, a.hacia.ll];
  if(EXP.info.esquinas.length >= 2) return [EXP.info.esquinas[0].ll, EXP.info.esquinas[1].ll];
  if(EXP.info.esquinas.length === 1) return [EXP.info.esquinas[0].ll];
  if(a.susp.length) return [[a.susp[0].lat, a.susp[0].lon]];
  return a.traza.length ? [a.traza[Math.floor(a.traza.length/2)]] : null;
}

function asegurarLeyenda(){
  if(!ctlExpLeyenda){
    ctlExpLeyenda = L.control({position: 'bottomleft'});
    ctlExpLeyenda.onAdd = function(){
      const div = L.DomUtil.create('div', 'expLeyenda');
      div.innerHTML =
        '<div><i class="l-desvio"></i>Recorrido alternativo</div>' +
        '<div><i class="l-habitual"></i>Recorrido habitual</div>' +
        '<div><i class="l-obs"></i>Tramo cortado</div>' +
        '<div><span class="expIcoSupr mini"><span>✕</span></span>Parada suprimida</div>' +
        '<div><span class="expIcoProv mini"><span>P</span></span>Parada provisoria</div>';
      L.DomEvent.disableClickPropagation(div);
      return div;
    };
    ctlExpLeyenda.addTo(mapa);
  }
}

function dibujarExpediente(ajustar){
  if(!capaExp) capaExp = L.layerGroup().addTo(mapa);
  capaExp.clearLayers();
  capaDesvios.clearLayers();
  if(!EXP || !EXP.info) return;
  const a = EXP.info.alts[EXP.alt];
  const zona = expLimites('todo');
  const zonaAmplia = zona ? zona.pad(1.2) : null;

  // recorridos habituales de las variantes de esta alteración
  if(EXP_CAPAS.habitual){
    for(const x of a.variantes)
      for(const parte of trazaDe(x.v).partes)
        capaExp.addLayer(L.polyline(parte, {color: EXP_GRIS, weight: 5, opacity: .55, interactive: false, renderer: renderer}));
  }
  // paradas habituales cercanas (sin las suprimidas)
  if(EXP_CAPAS.paradas && zonaAmplia){
    const supr = new Set(a.susp.map(function(x){ return x.cod; })), vistas = new Set();
    for(const x of a.variantes) for(const c of x.v[9]){
      if(supr.has(c) || vistas.has(c)) continue;
      vistas.add(c);
      const ll = coordParada(c);
      if(!ll || !zonaAmplia.contains(ll)) continue;
      capaExp.addLayer(L.circleMarker(ll, {radius: 4, color: '#fff', weight: 1.5, fillColor: '#4F5B70', fillOpacity: 1, renderer: renderer})
        .bindPopup('<b>Parada ' + c + '</b><br>' + esc(nombreParada(c))));
    }
  }
  // tramo obstruido
  const ob = expObstruccion();
  if(ob && ob.length === 2)
    capaExp.addLayer(L.polyline(ob, {color: '#1B1F2A', weight: 7, opacity: .85, dashArray: '2 9', lineCap: 'round', interactive: false}));
  if(ob){
    const c = ob.length === 2 ? [(ob[0][0]+ob[1][0])/2, (ob[0][1]+ob[1][1])/2] : ob[0];
    capaExp.addLayer(L.marker(c, {interactive: true, zIndexOffset: 500, icon: L.divIcon({className: 'expIcoObs',
      html: '<span>⛔</span>', iconSize: [26, 26], iconAnchor: [13, 13]})})
      .bindPopup('<b>Punto de obstrucción</b><br>' + esc(EXP.d.principal || EXP.d.titulo) +
        (EXP.d.entre ? '<br>Entre ' + esc(EXP.d.entre) : '')));
  }
  // recorrido alternativo: rojo, con flechas de sentido
  if(a.traza.length > 1){
    capaExp.addLayer(L.polyline(a.traza, {color: '#fff', weight: 11, opacity: .9, interactive: false}));
    capaExp.addLayer(L.polyline(a.traza, {color: EXP_ROJO, weight: 7, opacity: 1, interactive: false}));
    for(const f of expFlechas(a.traza))
      capaExp.addLayer(L.marker(f.ll, {interactive: false, icon: L.divIcon({className: 'expFlecha',
        html: '<i style="transform:rotate(' + f.ang.toFixed(0) + 'deg)">➤</i>', iconSize: [14, 14], iconAnchor: [7, 7]})}));
    const ini = a.traza[0], fin = a.traza[a.traza.length-1];
    capaExp.addLayer(L.circleMarker(ini, {radius: 6, color: '#fff', weight: 2, fillColor: EXP_ROJO, fillOpacity: 1})
      .bindPopup('<b>Comienza el desvío</b>' + (a.desde ? '<br>' + esc(a.desde.nombre) : '')));
    capaExp.addLayer(L.circleMarker(fin, {radius: 6, color: EXP_ROJO, weight: 3, fillColor: '#fff', fillOpacity: 1})
      .bindPopup('<b>Retoma el recorrido</b>' + (a.hacia ? '<br>' + esc(a.hacia.nombre) : '')));
  }
  if(EXP_CAPAS.supr) for(const x of a.susp){
    capaExp.addLayer(L.marker([x.lat, x.lon], {zIndexOffset: 800, icon: L.divIcon({className: 'expIcoSupr',
      html: '<span>✕</span>', iconSize: [20, 20], iconAnchor: [10, 10]})})
      .bindPopup('<b>Parada suprimida ' + esc(String(x.cod)) + '</b><br>' + esc(x.nombre || nombreParada(x.cod))));
  }
  if(EXP_CAPAS.prov) for(const x of a.prov){
    if(x.lat == null) continue;
    capaExp.addLayer(L.marker([x.lat, x.lon], {zIndexOffset: 900, icon: L.divIcon({className: 'expIcoProv',
      html: '<span>P</span>', iconSize: [20, 20], iconAnchor: [10, 10]})})
      .bindPopup('<b>Parada provisoria</b><br>' + esc(x.nombre || 'sin referencia')));
  }

  asegurarLeyenda();
  if(!ctlExpBotones){
    ctlExpBotones = L.control({position: 'topright'});
    ctlExpBotones.onAdd = function(){
      const div = L.DomUtil.create('div', 'expBotMapa');
      const mk = function(txt, fn){ const b = L.DomUtil.create('button', '', div); b.textContent = txt; b.onclick = fn; };
      mk('Centrar en la obstrucción', function(){
        const o = expObstruccion(); if(!o) return;
        if(o.length === 2) mapa.fitBounds(L.latLngBounds(o), {padding: [80, 80], maxZoom: 18});
        else mapa.setView(o[0], 17);
      });
      mk('Ajustar al desvío', function(){ const b = expLimites('desvio') || expLimites('todo'); if(b) mapa.fitBounds(b, {padding: [50, 50], maxZoom: 18}); });
      mk('Ajustar a las paradas', function(){ const b = expLimites('paradas'); if(b) mapa.fitBounds(b, {padding: [60, 60], maxZoom: 18}); });
      L.DomEvent.disableClickPropagation(div);
      return div;
    };
    ctlExpBotones.addTo(mapa);
  }
  if(ajustar && zona) mapa.fitBounds(zona, {padding: [50, 50], maxZoom: 18});
}

/* ================= ARRANQUE ================= */
async function iniciar(){
  iniciarMapa();

  if(SUPABASE_URL.indexOf('TU-PROYECTO') >= 0){
    $('config').classList.add('on');
    return;
  }
  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON);
  const { data } = await sb.auth.getSession();
  sesion = data.session;
  if(sesion){
    document.body.classList.add('conSesion');
    await verificarEditor();
    if(!esEditor) $('quien').textContent = sesion.user.email.split('@')[0];
  }
  // Sin sesión: no se fuerza el login. Queda como invitado, viendo los
  // desvíos activos; puede entrar cuando quiera con el botón "Ingresar".
  await cargarDesvios();
  setInterval(cargarDesvios, REFRESCO_MS);
  document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) cargarDesvios(); });

  $('btnIngresar').onclick = abrirLogin;
  $('btnCerrarLogin').onclick = cerrarLogin;
  $('btnEntrar').onclick = entrar;
  $('pass').addEventListener('keydown', e => { if(e.key === 'Enter') entrar(); });
  $('btnSalir').onclick = salir;
  $('btnActualizar').onclick = cargarDesvios;
  $('btnNuevo').onclick = nuevoDesvio;
  $('btnCerrarEditor').onclick = cerrarEditor;
  $('calle').addEventListener('input', e => { asegurarCalles(); buscarPorCalle(e.target.value); });
  $('grupoSel').addEventListener('change', e => cambiarGrupo(e.target.value));
  $('btnNuevoGrupo').addEventListener('click', () => cambiarGrupo('nuevo'));
  $('edLinea').addEventListener('input', e => buscarVariantes(e.target.value));
  $('edVariante').addEventListener('change', e => elegirVariante(e.target.value));
  $('h_recorrido').onclick = ()=> usarHerramienta('recorrido');
  $('h_suspender').onclick = ()=> usarHerramienta('suspender');
  $('h_provisoria').onclick = ()=> usarHerramienta('provisoria');
  $('edRecorrido').addEventListener('input', function(e){ e.target.dataset.tocado = '1'; });
  $('btnCalles').onclick = escribirCalles;
  $('btnDeshacer').onclick = deshacerTrazo;
  $('btnBorrarTrazo').onclick = borrarTrazo;
  $('btnBorrador').onclick = ()=> guardar('borrador');
  $('btnPublicar').onclick = ()=> guardar('activo');
  $('btnFinalizar').onclick = ()=> guardar('finalizado');
  $('btnEliminar').onclick = eliminar;
  $('lista').addEventListener('dblclick', ()=>{ if(esEditor && !modoSel && seleccionado) editarDesvio(seleccionado); });
  $('btnSeleccionar').onclick = ()=> modoSel ? salirModoSel() : entrarModoSel();
  $('btnBorrarSel').onclick = borrarSeleccionados;
  $('buscador').addEventListener('input', pintarLista);
  $('btnEditarSel').onclick = ()=>{ if(seleccionado) editarDesvio(seleccionado); };
  $('btnPDF').onclick = ()=>{
    if(!seleccionado){ aviso('Elegí primero un desvío de la lista', 'err'); return; }
    generarPDF(seleccionado);
  };
  $('btnCorreo').onclick = ()=>{
    if(!seleccionado){ aviso('Elegí primero un desvío de la lista', 'err'); return; }
    enviarPorCorreo(seleccionado);
  };
  $('envioConfirmar').onclick = confirmarEnvio;
  $('envioCancelar').onclick = ()=> $('envio').classList.remove('on');
  $('envioTodas').onclick = ()=>{
    const cajas = $('envioLista').querySelectorAll('input');
    const todas = Array.prototype.every.call(cajas, function(i){ return i.checked; });
    Array.prototype.forEach.call(cajas, function(i){ i.checked = !todas; });
  };
  document.addEventListener('keydown', e => {
    if(e.key === 'Escape' && EXP && !document.querySelector('.modal.on')) cerrarExpediente();
  });
  $('btnCopiar').onclick = ()=>{
    if(!seleccionado){ aviso('Elegí primero un desvío de la lista', 'err'); return; }
    copiarTexto(seleccionado);
  };
}

document.addEventListener('DOMContentLoaded', iniciar);
