const API = '/api/v1';
const state = { key: localStorage.getItem('sunat_admin_key') || '', offset: 0, limit: 25, total: 0, timer: null };

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

const BADGES = {
  ACEPTADO: 'b-ok',
  ACEPTADO_CON_OBSERVACIONES: 'b-warn',
  RECHAZADO: 'b-err',
  EXCEPCION: 'b-err',
  EN_COLA_SUNAT: 'b-info',
  PENDIENTE: 'b-info',
  ANULADO: 'b-warn',
};
const badge = (s) => `<span class="badge ${BADGES[s] || 'b-info'}">${esc(s)}</span>`;
const fecha = (v) => (v ? String(v).slice(0, 10) : '—');
const fechaHora = (v) => (v ? new Date(v).toLocaleString('es-PE') : '—');
const money = (v, m) => `${m || 'PEN'} ${Number(v || 0).toFixed(2)}`;

async function api(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: { 'x-api-key': state.key, ...(options.headers || {}) },
  });
  if (res.status === 401) { salir(); throw new Error('Clave maestra inválida'); }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message || `Error ${res.status}`);
  }
  return res;
}
const apiJson = (path, options) => api(path, options).then((r) => r.json());

function mostrarError(msg) {
  const box = $('error');
  if (!msg) { box.hidden = true; return; }
  box.hidden = false;
  box.textContent = msg;
}

/* ---------- filtros ---------- */
function queryFiltros(extra = {}) {
  const p = new URLSearchParams();
  const tenant = $('f-tenant').value, desde = $('f-desde').value, hasta = $('f-hasta').value;
  if (tenant) p.set('tenant_id', tenant);
  if (desde) p.set('desde', desde);
  if (hasta) p.set('hasta', hasta);
  for (const [k, v] of Object.entries(extra)) if (v !== '' && v != null) p.set(k, v);
  return p.toString();
}

async function descargarArchivo(docId, tipo, e) {
  if (e) e.stopPropagation();
  try {
    const res = await api(`/admin/documents/${docId}/${tipo}`);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tipo.toUpperCase()}-${docId}.${tipo === 'pdf' ? 'pdf' : 'zip'}`;
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (err) {
    mostrarError(`Error al descargar ${tipo.toUpperCase()}: ${err.message}`);
  }
}

async function copiarTexto(texto, btn, e) {
  if (e) e.stopPropagation();
  const ok = await copiar(texto);
  if (btn) {
    const orig = btn.innerHTML;
    btn.innerHTML = '<iconify-icon icon="solar:check-read-linear" style="color:var(--ok)"></iconify-icon>';
    setTimeout(() => { btn.innerHTML = orig; }, 1500);
  }
}

/* ---------- carga ---------- */
async function cargarOverview() {
  const data = await apiJson('/admin/overview?' + queryFiltros());

  const porEstado = Object.fromEntries(data.porEstado.map((e) => [e.state, e]));
  const total = data.porEstado.reduce((a, e) => a + e.cantidad, 0);
  const emitido = (porEstado.ACEPTADO?.monto || 0) + (porEstado.ACEPTADO_CON_OBSERVACIONES?.monto || 0);
  const aceptados = (porEstado.ACEPTADO?.cantidad || 0) + (porEstado.ACEPTADO_CON_OBSERVACIONES?.cantidad || 0);
  const rechazados = porEstado.RECHAZADO?.cantidad || 0;
  const excepciones = porEstado.EXCEPCION?.cantidad || 0;
  const totalErrores = rechazados + excepciones;

  // Actualizar badge de errores en la pestaña
  const bErr = $('tab-badge-errores');
  if (bErr) {
    if (totalErrores > 0) {
      bErr.hidden = false;
      bErr.textContent = totalErrores;
      bErr.className = 'tab-badge b-err';
    } else {
      bErr.hidden = true;
    }
  }

  const tarjeta = (k, v, s, cls, icon) => `<div class="card">
      <div class="card-top">
        <span class="k">${k}</span>
        <iconify-icon class="card-icon" icon="${icon}" ${cls ? `style="color:var(--${cls})"` : ''}></iconify-icon>
      </div>
      <div class="v" ${cls ? `style="color:var(--${cls})"` : ''}>${v}</div>
      <div class="s">${s || '&nbsp;'}</div>
    </div>`;

  $('cards').innerHTML = [
    tarjeta('Comprobantes', total, data.porTipo.map((t) => `${t.tipo}: ${t.cantidad}`).join(' · '), null, 'solar:documents-minimalistic-linear'),
    tarjeta('Aceptados', aceptados, total ? `${((aceptados / total) * 100).toFixed(1)} % del total` : '', 'ok', 'solar:check-circle-linear'),
    tarjeta('Rechazados', rechazados, 'requieren corregir y reemitir', 'err', 'solar:close-circle-linear'),
    tarjeta('Excepciones', excepciones, 'reintentables', 'err', 'solar:shield-warning-linear'),
    tarjeta('En cola SUNAT', porEstado.EN_COLA_SUNAT?.cantidad || 0, 'esperando respuesta', 'info', 'solar:clock-circle-linear'),
    tarjeta('Monto aceptado', emitido.toLocaleString('es-PE', { minimumFractionDigits: 2 }), 'suma de comprobantes aceptados', null, 'solar:wallet-money-linear'),
  ].join('');

  const sel = $('f-tenant');
  if (sel.options.length <= 1) {
    for (const e of data.empresas) {
      sel.insertAdjacentHTML('beforeend', `<option value="${esc(e.tenant_id)}">${esc(e.razon_social)} (${esc(e.ruc)})</option>`);
    }
  }

  // 1. Empresas (Desktop & Mobile Cards)
  $('emp-body').innerHTML = data.empresas.map((e) => `<tr>
      <td><strong>${esc(e.razon_social)}</strong></td>
      <td>
        <span>${esc(e.ruc)}</span>
        <button class="btn-copy" title="Copiar RUC" onclick="copiarTexto('${esc(e.ruc)}', this, event)">
          <iconify-icon icon="solar:copy-linear"></iconify-icon>
        </button>
      </td>
      <td>${e.operator ? esc(e.operator.nombre || e.operator.operator_id) : '<span class="badge b-warn">huérfana</span>'}</td>
      <td>${badge(e.ambiente === 'produccion' ? 'PRODUCCIÓN' : 'BETA')}</td>
      <td>${esc(e.sol_user)}</td>
      <td>${fecha(e.certificado?.valido_hasta)} ${e.certificado?.vencido ? '<span class="badge b-err">vencido</span>' : ''}</td>
      <td class="muted">${esc(e.webhook_url || '—')}</td>
      <td><button class="btn-mini" data-reasigna="${esc(e.tenant_id)}" data-razon="${esc(e.razon_social)}" data-op="${esc(e.operator?.operator_id || '')}">Reasignar</button></td>
    </tr>`).join('') || '<tr><td colspan="8"><div class="empty-state"><iconify-icon icon="solar:buildings-linear"></iconify-icon><div class="title">Sin empresas registradas</div><div class="desc">No hay empresas dadas de alta en la plataforma aún.</div></div></td></tr>';

  if ($('emp-cards')) {
    $('emp-cards').innerHTML = data.empresas.map((e) => `<div class="mobile-card">
      <div class="mobile-card-header">
        <div>
          <div class="mobile-card-title">
            <span>${esc(e.razon_social)}</span>
          </div>
          <div class="mobile-card-subtitle" style="display:flex; align-items:center; gap:4px">
            <span>RUC: ${esc(e.ruc)}</span>
            <button class="btn-copy" title="Copiar RUC" onclick="copiarTexto('${esc(e.ruc)}', this, event)">
              <iconify-icon icon="solar:copy-linear"></iconify-icon>
            </button>
          </div>
        </div>
        <div>${badge(e.ambiente === 'produccion' ? 'PRODUCCIÓN' : 'BETA')}</div>
      </div>
      <div class="mobile-card-grid">
        <div class="mobile-card-item">
          <span class="mobile-card-label">Cliente</span>
          <span class="mobile-card-value">${e.operator ? esc(e.operator.nombre || e.operator.operator_id) : '<span class="badge b-warn">huérfana</span>'}</span>
        </div>
        <div class="mobile-card-item">
          <span class="mobile-card-label">Usuario SOL</span>
          <span class="mobile-card-value">${esc(e.sol_user)}</span>
        </div>
        <div class="mobile-card-item full-width">
          <span class="mobile-card-label">Certificado Digital</span>
          <span class="mobile-card-value">${fecha(e.certificado?.valido_hasta)} ${e.certificado?.vencido ? '<span class="badge b-err">vencido</span>' : ''}</span>
        </div>
        ${e.webhook_url ? `<div class="mobile-card-item full-width">
          <span class="mobile-card-label">Webhook</span>
          <span class="mobile-card-value muted" style="font-size:11px">${esc(e.webhook_url)}</span>
        </div>` : ''}
      </div>
      <div class="mobile-card-footer">
        <span class="muted" style="font-size:11px">Tenant: ${esc(e.tenant_id)}</span>
        <button class="btn-mini" data-reasigna="${esc(e.tenant_id)}" data-razon="${esc(e.razon_social)}" data-op="${esc(e.operator?.operator_id || '')}">
          <iconify-icon icon="solar:user-hand-up-linear"></iconify-icon> Reasignar
        </button>
      </div>
    </div>`).join('') || '<div class="empty-state"><iconify-icon icon="solar:buildings-linear"></iconify-icon><div class="title">Sin empresas registradas</div><div class="desc">No hay empresas dadas de alta en la plataforma aún.</div></div>';
  }

  const reasignaBtns = document.querySelectorAll('button[data-reasigna]');
  for (const btn of reasignaBtns) {
    btn.onclick = () => abrirReasignar(btn.dataset.reasigna, btn.dataset.razon, btn.dataset.op || null);
  }

  // 2. Resúmenes y Bajas (Desktop & Mobile Cards)
  $('res-body').innerHTML = data.resumenes.map((r) => `<tr>
      <td>${esc(r.tipo)}</td><td>${esc(r.nombre_archivo)}</td><td>${fecha(r.fecha_referencia)}</td>
      <td>${esc(r.ticket || '—')}</td><td>${badge(r.state)}</td>
      <td class="muted">${esc(r.sunat_description || '')}</td>
    </tr>`).join('') || '<tr><td colspan="6"><div class="empty-state"><iconify-icon icon="solar:documents-linear"></iconify-icon><div class="title">Sin resúmenes ni bajas</div><div class="desc">No se han emitido resúmenes diarios de boletas o comunicaciones de baja recientes.</div></div></td></tr>';

  if ($('res-cards')) {
    $('res-cards').innerHTML = data.resumenes.map((r) => `<div class="mobile-card">
      <div class="mobile-card-header">
        <div>
          <div class="mobile-card-title">${esc(r.tipo)}</div>
          <div class="mobile-card-subtitle">${esc(r.nombre_archivo)}</div>
        </div>
        <div>${badge(r.state)}</div>
      </div>
      <div class="mobile-card-grid">
        <div class="mobile-card-item">
          <span class="mobile-card-label">Fecha Ref.</span>
          <span class="mobile-card-value">${fecha(r.fecha_referencia)}</span>
        </div>
        <div class="mobile-card-item">
          <span class="mobile-card-label">Ticket</span>
          <span class="mobile-card-value">${esc(r.ticket || '—')}</span>
        </div>
        ${r.sunat_description ? `<div class="mobile-card-item full-width">
          <span class="mobile-card-label">Descripción SUNAT</span>
          <span class="mobile-card-value muted">${esc(r.sunat_description)}</span>
        </div>` : ''}
      </div>
    </div>`).join('') || '<div class="empty-state"><iconify-icon icon="solar:documents-linear"></iconify-icon><div class="title">Sin resúmenes ni bajas</div><div class="desc">No se han emitido resúmenes diarios de boletas o comunicaciones de baja recientes.</div></div>';
  }

  // 3. Últimos Errores (Desktop & Mobile Cards)
  $('err-body').innerHTML = data.ultimosErrores.map((e) => `<tr data-id="${esc(e.id)}">
      <td><strong>${esc(e.nombre_archivo)}</strong></td><td>${badge(e.sunat_state)}</td><td>${esc(e.sunat_code || '—')}</td>
      <td class="muted">${esc((e.sunat_description || e.last_error || '').slice(0, 120))}</td>
      <td>${fechaHora(e.created_at)}</td>
    </tr>`).join('') || '<tr><td colspan="5"><div class="empty-state"><iconify-icon icon="solar:shield-check-linear" style="color:var(--ok)"></iconify-icon><div class="title">Sin errores recientes</div><div class="desc">Todos los comprobantes y procesos se han procesado de forma exitosa. 🎉</div></div></td></tr>';

  if ($('err-cards')) {
    $('err-cards').innerHTML = data.ultimosErrores.map((e) => `<div class="mobile-card" data-id="${esc(e.id)}" onclick="abrirDetalle('${esc(e.id)}')">
      <div class="mobile-card-header">
        <div>
          <div class="mobile-card-title">${esc(e.nombre_archivo)}</div>
          <div class="mobile-card-subtitle">Código SUNAT: ${esc(e.sunat_code || '—')}</div>
        </div>
        <div>${badge(e.sunat_state)}</div>
      </div>
      <div class="mobile-card-grid">
        <div class="mobile-card-item full-width">
          <span class="mobile-card-label">Detalle del error</span>
          <span class="mobile-card-value muted">${esc(e.sunat_description || e.last_error || '—')}</span>
        </div>
      </div>
      <div class="mobile-card-footer">
        <span class="muted" style="font-size:11px">${fechaHora(e.created_at)}</span>
        <button class="btn-mini" onclick="event.stopPropagation(); abrirDetalle('${esc(e.id)}')">
          <iconify-icon icon="solar:eye-linear"></iconify-icon> Ver detalle
        </button>
      </div>
    </div>`).join('') || '<div class="empty-state"><iconify-icon icon="solar:shield-check-linear" style="color:var(--ok)"></iconify-icon><div class="title">Sin errores recientes</div><div class="desc">Todos los comprobantes y procesos se han procesado de forma exitosa. 🎉</div></div>';
  }

  for (const tr of $('err-body').querySelectorAll('tr[data-id]')) {
    tr.onclick = () => abrirDetalle(tr.dataset.id);
  }

  // Renderizar o actualizar los gráficos de ApexCharts
  renderCharts(data);
}

function renderDocsSkeleton() {
  const filas = 5;
  let htmlDesktop = '';
  let htmlMobile = '';
  for (let i = 0; i < filas; i++) {
    htmlDesktop += `<tr class="skeleton-row">
      <td><div class="skeleton-bar" style="width:110px"></div></td>
      <td><div class="skeleton-bar" style="width:140px"></div></td>
      <td><div class="skeleton-bar" style="width:120px"></div></td>
      <td><div class="skeleton-bar" style="width:75px"></div></td>
      <td><div class="skeleton-bar" style="width:80px; margin-left:auto"></div></td>
      <td><div class="skeleton-bar" style="width:90px"></div></td>
      <td><div class="skeleton-bar" style="width:60px"></div></td>
      <td><div class="skeleton-bar" style="width:100px"></div></td>
      <td><div class="skeleton-bar" style="width:85px"></div></td>
    </tr>`;
    htmlMobile += `<div class="skeleton-card">
      <div style="display:flex; justify-content:space-between">
        <div class="skeleton-bar" style="width:120px; height:18px"></div>
        <div class="skeleton-bar" style="width:80px; height:18px"></div>
      </div>
      <div class="skeleton-bar" style="width:180px"></div>
      <div class="skeleton-bar" style="width:140px"></div>
      <div style="display:flex; justify-content:space-between; margin-top:4px">
        <div class="skeleton-bar" style="width:90px; height:16px"></div>
        <div class="skeleton-bar" style="width:90px; height:20px"></div>
      </div>
    </div>`;
  }
  if ($('docs-body')) $('docs-body').innerHTML = htmlDesktop;
  if ($('docs-cards')) $('docs-cards').innerHTML = htmlMobile;
}

async function cargarDocumentos() {
  renderDocsSkeleton();
  const qVal = $('f-q').value.trim();
  const stVal = $('f-state').value;
  const tpVal = $('f-tipo').value;

  // Manejo del botón Limpiar Filtros
  const btnLimpiar = $('limpiar-filtros');
  if (btnLimpiar) {
    btnLimpiar.style.display = (qVal || stVal || tpVal) ? 'inline-flex' : 'none';
  }

  const filtros = queryFiltros({
    q: qVal,
    state: stVal,
    tipo: tpVal,
    limit: state.limit,
    offset: state.offset,
  });

  try {
    const data = await apiJson('/admin/documents?' + filtros);
    state.total = data.total;

    // 1. Render Desktop Table
    $('docs-body').innerHTML = data.items.map((d) => `<tr data-id="${esc(d.id)}">
        <td>
          <div style="display:flex; align-items:center; gap:4px">
            <strong>${esc(d.comprobante)}</strong>
            <button class="btn-copy" title="Copiar número" onclick="copiarTexto('${esc(d.comprobante)}', this, event)">
              <iconify-icon icon="solar:copy-linear"></iconify-icon>
            </button>
          </div>
          <span class="muted" style="font-size:11px">${esc(d.tipo_comprobante)}</span>
        </td>
        <td>${esc(d.razon_social)}</td>
        <td>${esc(d.cliente || '—')}<br><span class="muted" style="font-size:11px">${esc(d.cliente_num_doc || '')}</span></td>
        <td>${fecha(d.fecha_emision)}</td>
        <td class="num"><strong>${money(d.monto_total, d.moneda)}</strong></td>
        <td>${badge(d.state)}</td>
        <td>
          <span title="${esc(d.sunat_description || '')}">${esc(d.sunat_code ?? '—')}</span>
        </td>
        <td>
          <div style="display:flex; gap:4px; align-items:center" onclick="event.stopPropagation()">
            ${d.files?.xml ? `<button class="btn-mini" title="Descargar XML" onclick="descargarArchivo('${esc(d.id)}', 'xml', event)"><iconify-icon icon="solar:code-file-linear"></iconify-icon> XML</button>` : ''}
            ${d.files?.cdr ? `<button class="btn-mini" title="Descargar CDR" onclick="descargarArchivo('${esc(d.id)}', 'cdr', event)"><iconify-icon icon="solar:verified-check-linear"></iconify-icon> CDR</button>` : ''}
            ${d.files?.pdf ? `<button class="btn-mini" title="Descargar PDF" onclick="descargarArchivo('${esc(d.id)}', 'pdf', event)"><iconify-icon icon="solar:printer-linear"></iconify-icon> PDF</button>` : ''}
          </div>
        </td>
        <td class="muted">${fechaHora(d.created_at)}</td>
      </tr>`).join('') || '<tr><td colspan="9"><div class="empty-state"><iconify-icon icon="solar:document-text-linear"></iconify-icon><div class="title">Sin comprobantes para estos filtros</div><div class="desc">Intente ajustar los parámetros de búsqueda o limpiar los filtros seleccionados.</div></div></td></tr>';

    // 2. Render Mobile Cards
    const cardsEl = $('docs-cards');
    if (cardsEl) {
      cardsEl.innerHTML = data.items.map((d) => `<div class="mobile-card" data-id="${esc(d.id)}" onclick="abrirDetalle('${esc(d.id)}')">
        <div class="mobile-card-header">
          <div>
            <div class="mobile-card-title">
              <span>${esc(d.comprobante)}</span>
              <button class="btn-copy" title="Copiar número" onclick="copiarTexto('${esc(d.comprobante)}', this, event)">
                <iconify-icon icon="solar:copy-linear"></iconify-icon>
              </button>
            </div>
            <div class="mobile-card-subtitle">${esc(d.tipo_comprobante)} · ${fecha(d.fecha_emision)}</div>
          </div>
          <div>${badge(d.state)}</div>
        </div>
        <div class="mobile-card-grid">
          <div class="mobile-card-item full-width">
            <span class="mobile-card-label">Empresa</span>
            <span class="mobile-card-value"><strong>${esc(d.razon_social)}</strong></span>
          </div>
          <div class="mobile-card-item full-width">
            <span class="mobile-card-label">Cliente</span>
            <span class="mobile-card-value">${esc(d.cliente || '—')} ${d.cliente_num_doc ? `<span class="muted">(${esc(d.cliente_num_doc)})</span>` : ''}</span>
          </div>
          <div class="mobile-card-item">
            <span class="mobile-card-label">Monto Total</span>
            <span class="mobile-card-value" style="font-weight:700; color:var(--text-main)">${money(d.monto_total, d.moneda)}</span>
          </div>
          <div class="mobile-card-item">
            <span class="mobile-card-label">Respuesta SUNAT</span>
            <span class="mobile-card-value">${esc(d.sunat_code ?? '—')}</span>
          </div>
        </div>
        <div class="mobile-card-footer" onclick="event.stopPropagation()">
          <span class="muted" style="font-size:11px">${fechaHora(d.created_at)}</span>
          <div style="display:flex; gap:4px">
            ${d.files?.xml ? `<button class="btn-mini" title="Descargar XML" onclick="descargarArchivo('${esc(d.id)}', 'xml', event)"><iconify-icon icon="solar:code-file-linear"></iconify-icon> XML</button>` : ''}
            ${d.files?.cdr ? `<button class="btn-mini" title="Descargar CDR" onclick="descargarArchivo('${esc(d.id)}', 'cdr', event)"><iconify-icon icon="solar:verified-check-linear"></iconify-icon> CDR</button>` : ''}
            ${d.files?.pdf ? `<button class="btn-mini" title="Descargar PDF" onclick="descargarArchivo('${esc(d.id)}', 'pdf', event)"><iconify-icon icon="solar:printer-linear"></iconify-icon> PDF</button>` : ''}
          </div>
        </div>
      </div>`).join('') || '<div class="empty-state"><iconify-icon icon="solar:document-text-linear"></iconify-icon><div class="title">Sin comprobantes para estos filtros</div><div class="desc">Intente ajustar los parámetros de búsqueda o limpiar los filtros seleccionados.</div></div>';
    }

    for (const tr of $('docs-body').querySelectorAll('tr[data-id]')) {
      tr.onclick = () => abrirDetalle(tr.dataset.id);
    }
    const hasta = Math.min(state.offset + state.limit, data.total);
    $('docs-count').textContent = data.total
      ? `${state.offset + 1}–${hasta} de ${data.total}`
      : 'Sin resultados';
    $('prev').disabled = state.offset === 0;
    $('next').disabled = hasta >= data.total;
  } catch (err) {
    $('docs-body').innerHTML = `<tr><td colspan="9" class="empty" style="color:var(--err)">Error al cargar comprobantes: ${esc(err.message)}</td></tr>`;
    if ($('docs-cards')) $('docs-cards').innerHTML = `<div class="empty" style="color:var(--err); padding:16px">Error al cargar comprobantes: ${esc(err.message)}</div>`;
    throw err;
  }
}

async function cargarCola() {
  const data = await apiJson('/admin/queue');
  const bCola = $('tab-badge-cola');
  if (!data.habilitada) {
    $('cola-counts').innerHTML = '<span class="muted">La cola no está habilitada (falta REDIS_URL).</span>';
    $('cola-body').innerHTML = '';
    if (bCola) bCola.hidden = true;
    return;
  }

  const failedCount = data.counts?.failed || 0;
  if (bCola) {
    if (failedCount > 0) {
      bCola.hidden = false;
      bCola.textContent = failedCount;
      bCola.className = 'tab-badge b-err';
    } else {
      bCola.hidden = true;
    }
  }

  $('cola-counts').innerHTML = Object.entries(data.counts)
    .map(([k, v]) => `<span class="badge ${k === 'failed' && v ? 'b-err' : 'b-info'}">${esc(k)}: ${v}</span>`)
    .join(' ');
  // Desktop Table
  $('cola-body').innerHTML = data.failed.map((j) => `<tr>
      <td>${esc(j.id)}</td><td>${esc(j.name)}</td><td class="muted">${esc(j.tenant_id || '—')}</td>
      <td>${j.intentos}</td><td class="muted">${esc((j.motivo || '').slice(0, 140))}</td>
      <td><button class="primary btn-mini" data-job="${esc(j.id)}"><iconify-icon icon="solar:restart-linear"></iconify-icon> Reintentar</button></td>
    </tr>`).join('') || '<tr><td colspan="6"><div class="empty-state"><iconify-icon icon="solar:check-circle-linear" style="color:var(--ok)"></iconify-icon><div class="title">Sin trabajos fallidos</div><div class="desc">La cola asíncrona de procesamiento está completamente al día.</div></div></td></tr>';

  // Mobile Cards
  if ($('cola-cards')) {
    $('cola-cards').innerHTML = data.failed.map((j) => `<div class="mobile-card">
      <div class="mobile-card-header">
        <div>
          <div class="mobile-card-title">${esc(j.name)}</div>
          <div class="mobile-card-subtitle">Job ID: ${esc(j.id)}</div>
        </div>
        <div><span class="badge b-err">${j.intentos} intento${j.intentos === 1 ? '' : 's'}</span></div>
      </div>
      <div class="mobile-card-grid">
        <div class="mobile-card-item">
          <span class="mobile-card-label">Empresa / Tenant</span>
          <span class="mobile-card-value">${esc(j.tenant_id || '—')}</span>
        </div>
        <div class="mobile-card-item full-width">
          <span class="mobile-card-label">Motivo del fallo</span>
          <span class="mobile-card-value muted">${esc(j.motivo || '—')}</span>
        </div>
      </div>
      <div class="mobile-card-footer">
        <span></span>
        <button class="primary btn-mini" data-job="${esc(j.id)}">
          <iconify-icon icon="solar:restart-linear"></iconify-icon> Reintentar
        </button>
      </div>
    </div>`).join('') || '<div class="empty-state"><iconify-icon icon="solar:check-circle-linear" style="color:var(--ok)"></iconify-icon><div class="title">Sin trabajos fallidos</div><div class="desc">La cola asíncrona de procesamiento está completamente al día.</div></div>';
  }

  const retryBtns = document.querySelectorAll('button[data-job]');
  for (const btn of retryBtns) {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await api(`/admin/queue/jobs/${btn.dataset.job}/retry`, { method: 'POST' });
        await cargarCola();
      } catch (e) { mostrarError(e.message); btn.disabled = false; }
    };
  }
}

/* ---------- clientes y planes de créditos ---------- */
const PLAN_NOMBRES = {
  free: 'Gratis (100 créditos)',
  starter: 'Esencial (1,000 créditos)',
  pro: 'Emprendedor (2,500 créditos)',
  business: 'Experto (7,500 créditos)',
  enterprise: 'Corporativo (Ilimitado)',
};

const PLAN_LABELS = {
  free: 'Gratis',
  starter: 'Esencial',
  pro: 'Emprendedor',
  business: 'Experto',
  enterprise: 'Corporativo',
};

function formatPlanBadge(plan) {
  const p = (plan || 'free').toLowerCase();
  const label = PLAN_LABELS[p] || p;
  return `<span class="badge-plan plan-${p}">${esc(label)}</span>`;
}

function formatConsumoProgress(consumo, limite) {
  if (limite < 0) {
    return `<div class="plan-progress-wrap">
      <div class="plan-progress-header">
        <span><strong>${consumo}</strong> créditos usados</span>
        <span class="muted">Sin límite</span>
      </div>
      <div class="plan-progress-bar"><div class="plan-progress-fill fill-ok" style="width:100%"></div></div>
    </div>`;
  }
  const pct = Math.min(100, Math.round((consumo / (limite || 1)) * 100));
  const colorCls = pct >= 90 ? 'fill-err' : pct >= 75 ? 'fill-warn' : 'fill-ok';
  return `<div class="plan-progress-wrap">
    <div class="plan-progress-header">
      <span><strong>${consumo}</strong> / ${limite} créditos</span>
      <span class="muted">${pct}%</span>
    </div>
    <div class="plan-progress-bar"><div class="plan-progress-fill ${colorCls}" style="width:${pct}%"></div></div>
  </div>`;
}

async function cargarOperadores() {
  const data = await apiJson('/operators');
  state.operadores = data;

  // Desktop Table
  $('op-body').innerHTML = data.map((o) => `<tr>
      <td>
        <div style="font-weight:700; color:var(--text-main)">${esc(o.nombre)}</div>
        <div style="font-size:11px; font-family:monospace; color:var(--text-muted)">${esc(o.operator_id)}</div>
      </td>
      <td>${formatConsumoProgress(o.comprobantes_mes ?? 0, o.monthly_document_limit ?? 100)}</td>
      <td>${o.activo ? '<span class="badge b-ok">activo</span>' : '<span class="badge b-warn">inactivo</span>'}</td>
      <td style="white-space:nowrap">
        <div style="display:inline-flex; align-items:center; gap:6px; justify-content:flex-start">
          <details class="dropdown">
            <summary title="Datos del Cliente" aria-label="Datos del Cliente">
              <iconify-icon icon="solar:user-bold-duotone" style="font-size:16px; color:var(--text-main)"></iconify-icon>
            </summary>
            <ul>
              <li>
                <button data-mostrar="${esc(o.operator_id)}">
                  <iconify-icon icon="solar:eye-linear" style="color:var(--info)"></iconify-icon> Ver ficha detallada
                </button>
              </li>
              <li>
                <button data-editar="${esc(o.operator_id)}" data-nombre="${esc(o.nombre)}">
                  <iconify-icon icon="solar:pen-linear" style="color:var(--primary)"></iconify-icon> Editar nombre
                </button>
              </li>
              <li>
                <button data-toggle="${esc(o.operator_id)}" data-activo="${o.activo ? 1 : 0}">
                  <iconify-icon icon="${o.activo ? 'solar:shield-cross-linear' : 'solar:shield-check-linear'}" style="color:${o.activo ? 'var(--warn)' : 'var(--ok)'}"></iconify-icon> ${o.activo ? 'Desactivar cliente' : 'Activar cliente'}
                </button>
              </li>
              <li>
                <button class="text-danger" data-eliminar="${esc(o.operator_id)}">
                  <iconify-icon icon="solar:trash-bin-trash-linear"></iconify-icon> Eliminar cliente
                </button>
              </li>
            </ul>
          </details>

          <details class="dropdown">
            <summary title="Suscripción y Accesos" aria-label="Suscripción y Accesos">
              <iconify-icon icon="solar:crown-star-bold-duotone" style="font-size:16px; color:var(--primary)"></iconify-icon>
            </summary>
            <ul>
              <li>
                <button data-plan="${esc(o.operator_id)}">
                  <iconify-icon icon="solar:crown-star-linear" style="color:var(--primary)"></iconify-icon> Cambiar plan mensual
                </button>
              </li>
              <li>
                <button data-packs="${esc(o.operator_id)}">
                  <iconify-icon icon="solar:wallet-money-linear" style="color:var(--ok)"></iconify-icon> Recargar bolsa prepago
                </button>
              </li>
              <li>
                <button data-claves="${esc(o.operator_id)}">
                  <iconify-icon icon="solar:key-linear" style="color:var(--warn)"></iconify-icon> Gestionar / crear claves API
                </button>
              </li>
            </ul>
          </details>
        </div>
      </td>
    </tr>`).join('') || '<tr><td colspan="4" class="empty">Sin clientes. Crea el primero.</td></tr>';

  // Mobile Cards
  if ($('op-cards')) {
    $('op-cards').innerHTML = data.map((o) => `<div class="mobile-card">
      <div class="mobile-card-header">
        <div>
          <div class="mobile-card-title">${esc(o.nombre)}</div>
          <div class="mobile-card-subtitle">${esc(o.operator_id)}</div>
        </div>
        <div>${o.activo ? '<span class="badge b-ok">activo</span>' : '<span class="badge b-warn">inactivo</span>'}</div>
      </div>
      <div class="mobile-card-grid">
        <div class="mobile-card-item full-width">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px">
            <span class="mobile-card-label">Créditos del Mes</span>
            <span style="font-size:11px; font-weight:600; text-transform:uppercase; color:var(--primary)">${esc(o.plan_id)}</span>
          </div>
          ${formatConsumoProgress(o.comprobantes_mes ?? 0, o.monthly_document_limit ?? 100)}
        </div>
      </div>
      <div class="mobile-card-footer" style="gap:8px; justify-content:flex-end">
        <details class="dropdown">
          <summary title="Datos del Cliente" aria-label="Datos del Cliente">
            <iconify-icon icon="solar:user-bold-duotone" style="font-size:16px"></iconify-icon>
          </summary>
          <ul>
            <li><button data-mostrar="${esc(o.operator_id)}"><iconify-icon icon="solar:eye-linear"></iconify-icon> Ver ficha</button></li>
            <li><button data-editar="${esc(o.operator_id)}" data-nombre="${esc(o.nombre)}"><iconify-icon icon="solar:pen-linear"></iconify-icon> Editar</button></li>
            <li><button data-toggle="${esc(o.operator_id)}" data-activo="${o.activo ? 1 : 0}"><iconify-icon icon="${o.activo ? 'solar:shield-cross-linear' : 'solar:shield-check-linear'}"></iconify-icon> ${o.activo ? 'Desactivar' : 'Activar'}</button></li>
            <li><button class="text-danger" data-eliminar="${esc(o.operator_id)}"><iconify-icon icon="solar:trash-bin-trash-linear"></iconify-icon> Eliminar</button></li>
          </ul>
        </details>
        <details class="dropdown">
          <summary title="Suscripción y Accesos" aria-label="Suscripción y Accesos">
            <iconify-icon icon="solar:crown-star-bold-duotone" style="font-size:16px; color:var(--primary)"></iconify-icon>
          </summary>
          <ul>
            <li><button data-plan="${esc(o.operator_id)}"><iconify-icon icon="solar:crown-star-linear"></iconify-icon> Cambiar plan</button></li>
            <li><button data-packs="${esc(o.operator_id)}"><iconify-icon icon="solar:wallet-money-linear"></iconify-icon> Bolsa prepago</button></li>
            <li><button data-claves="${esc(o.operator_id)}"><iconify-icon icon="solar:key-linear"></iconify-icon> Claves API</button></li>
          </ul>
        </details>
      </div>
    </div>`).join('') || '<div class="empty-state"><iconify-icon icon="solar:users-group-two-rounded-linear"></iconify-icon><div class="title">Sin clientes</div><div class="desc">Crea el primer cliente para comenzar a integrar empresas.</div></div>';
  }

  // Cierra el dropdown al seleccionar una opción y permite cerrar al hacer clic afuera
  document.querySelectorAll('details.dropdown ul button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = btn.closest('details.dropdown');
      if (d) d.removeAttribute('open');
    });
  });

  // Cierra otros dropdowns cuando se abre uno
  document.querySelectorAll('details.dropdown').forEach((details) => {
    details.addEventListener('toggle', () => {
      if (details.open) {
        document.querySelectorAll('details.dropdown[open]').forEach((other) => {
          if (other !== details) other.removeAttribute('open');
        });
      }
    });
  });

  // Clic fuera cierra cualquier dropdown abierto
  if (!window._dropdownOutsideClickAttached) {
    window._dropdownOutsideClickAttached = true;
    document.addEventListener('click', (e) => {
      if (!e.target.closest('details.dropdown')) {
        document.querySelectorAll('details.dropdown[open]').forEach((d) => d.removeAttribute('open'));
      }
    });
  }

  const mostrarBtns = document.querySelectorAll('button[data-mostrar]');
  for (const btn of mostrarBtns) {
    btn.onclick = () => abrirDetallesOperador(btn.dataset.mostrar);
  }
  const editBtns = document.querySelectorAll('button[data-editar]');
  for (const btn of editBtns) {
    btn.onclick = () => abrirEditarOperador(btn.dataset.editar, btn.dataset.nombre);
  }
  const planBtns = document.querySelectorAll('button[data-plan]');
  for (const btn of planBtns) {
    btn.onclick = () => abrirEditarPlan(btn.dataset.plan);
  }
  const packsBtns = document.querySelectorAll('button[data-packs]');
  for (const btn of packsBtns) {
    btn.onclick = () => abrirRecargaPacks(btn.dataset.packs);
  }
  const clavesBtns = document.querySelectorAll('button[data-claves]');
  for (const btn of clavesBtns) {
    btn.onclick = () => abrirClaves(btn.dataset.claves);
  }
  const toggleBtns = document.querySelectorAll('button[data-toggle]');
  for (const btn of toggleBtns) {
    btn.onclick = async () => {
      const activo = btn.dataset.activo === '1';
      try {
        btn.disabled = true;
        await api(`/operators/${btn.dataset.toggle}/activate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ activo: !activo }),
        });
        await cargarOperadores();
      } catch (e) { mostrarError(e.message); btn.disabled = false; }
    };
  }
  const delBtns = document.querySelectorAll('button[data-eliminar]');
  for (const btn of delBtns) {
    btn.onclick = async () => {
      if (!confirm(`¿Eliminar el operador "${btn.dataset.eliminar}"?\n\nSus empresas quedarán huérfanas (reasignables) y no se perderá su historial de comprobantes. Esta acción no se puede deshacer.`)) return;
      try {
        btn.disabled = true;
        await api(`/operators/${btn.dataset.eliminar}`, { method: 'DELETE' });
        await cargarOperadores();
      } catch (e) { mostrarError(e.message); btn.disabled = false; }
    };
  }
}

/** Diálogo: cambiar plan / suscripción de un cliente */
function abrirEditarPlan(operatorId) {
  const op = (state.operadores || []).find((o) => o.operator_id === operatorId);
  if (!op) return;

  $('opf-title').textContent = `Plan de Suscripción · ${op.nombre || operatorId}`;
  $('opf-body').innerHTML = `
    <p class="muted" style="margin-top:0">Configura el plan mensual y la bolsa de créditos para <strong>${esc(op.nombre)}</strong>.</p>
    <dl class="kv">
      <dt><label for="plan-sel">Plan Mensual</label></dt>
      <dd>
        <select id="plan-sel" style="width:100%">
          <option value="free" ${op.plan_id === 'free' ? 'selected' : ''}>Gratis · S/ 0.00 (100 créditos/mes)</option>
          <option value="starter" ${op.plan_id === 'starter' ? 'selected' : ''}>Esencial · S/ 25.00 (1,000 créditos/mes)</option>
          <option value="pro" ${op.plan_id === 'pro' ? 'selected' : ''}>Emprendedor · S/ 69.00 (2,500 créditos/mes)</option>
          <option value="business" ${op.plan_id === 'business' ? 'selected' : ''}>Experto · S/ 149.00 (7,500 créditos/mes)</option>
          <option value="enterprise" ${op.plan_id === 'enterprise' ? 'selected' : ''}>Corporativo · Personalizado (Ilimitado / Custom)</option>
        </select>
      </dd>
      <dt><label for="plan-limite">Límite de Créditos</label></dt>
      <dd>
        <input id="plan-limite" type="number" value="${op.monthly_document_limit}" style="width:100%" placeholder="1000 (-1 para ilimitado)">
        <span class="muted" style="font-size:11px">Créditos asignados por mes (-1 = ilimitado).</span>
      </dd>
    </dl>
    <p id="plan-err" class="err-box" hidden></p>
    <div class="actions">
      <button class="primary" id="plan-save">Guardar Plan</button>
      <button onclick="document.getElementById('op-form').close()">Cancelar</button>
    </div>`;

  const sel = $('plan-sel');
  const inp = $('plan-limite');
  const defaults = { free: 100, starter: 1000, pro: 2500, business: 7500, enterprise: -1 };
  sel.onchange = () => {
    inp.value = defaults[sel.value] ?? 100;
  };

  $('plan-save').onclick = async () => {
    const plan_id = sel.value;
    const monthly_document_limit = Number(inp.value);
    const err = $('plan-err');
    err.hidden = true;
    $('plan-save').disabled = true;
    try {
      await apiJson(`/operators/${operatorId}/plan`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plan_id, monthly_document_limit }),
      });
      $('op-form').close();
      await cargarOperadores();
    } catch (e) {
      err.hidden = false;
      err.textContent = e.message;
      $('plan-save').disabled = false;
    }
  };
  $('op-form').showModal();
}

/** Diálogo: mostrar todos los datos detallados del cliente */
function abrirDetallesOperador(operatorId) {
  const op = (state.operadores || []).find((o) => o.operator_id === operatorId);
  if (!op) return;

  const planInfo = {
    free: { nombre: 'Gratis', desc: '100 créditos/mes · S/ 0.00' },
    starter: { nombre: 'Esencial', desc: '1,000 créditos/mes · S/ 25.00' },
    pro: { nombre: 'Emprendedor', desc: '2,500 créditos/mes · S/ 69.00' },
    business: { nombre: 'Experto', desc: '7,500 créditos/mes · S/ 149.00' },
    enterprise: { nombre: 'Corporativo', desc: 'Ilimitado / Medida' },
  }[op.plan_id] || { nombre: op.plan_id, desc: 'Plan personalizado' };

  $('opf-title').textContent = `Ficha del Cliente · ${op.nombre || operatorId}`;
  $('opf-body').innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; background:var(--bg-subtle); border:1px solid var(--border); border-radius:10px; padding:12px 16px">
      <div>
        <div style="font-size:18px; font-weight:700; color:var(--text-main)">${esc(op.nombre)}</div>
        <div style="font-size:12px; font-family:monospace; color:var(--text-muted)">${esc(op.operator_id)}</div>
      </div>
      <div>
        ${op.activo ? '<span class="badge b-ok">Activo</span>' : '<span class="badge b-warn">Inactivo</span>'}
      </div>
    </div>

    <dl class="kv">
      <dt>Cliente ID (Inmutable)</dt>
      <dd><code>${esc(op.operator_id)}</code></dd>

      <dt>Plan Actual</dt>
      <dd>
        <div style="display:flex; align-items:center; gap:8px">
          ${formatPlanBadge(op.plan_id)}
          <span style="font-size:12px; color:var(--text-muted)">(${esc(planInfo.desc)})</span>
        </div>
      </dd>

      <dt>Consumo del Mes</dt>
      <dd>
        <div style="margin-bottom:4px">
          <strong>${Number(op.comprobantes_mes || 0).toLocaleString()}</strong> / ${op.monthly_document_limit === -1 ? 'Sin límite' : Number(op.monthly_document_limit || 0).toLocaleString()} comprobantes emitidos
        </div>
        ${formatConsumoProgress(op.comprobantes_mes ?? 0, op.monthly_document_limit ?? 100)}
      </dd>

      <dt>Bolsa Prepago</dt>
      <dd>
        <div style="display:flex; align-items:center; gap:8px">
          <strong style="color:var(--ok)">${Number(op.creditos_prepago || 0).toLocaleString()}</strong> créditos acumulados sin vencer
        </div>
      </dd>

      <dt>Empresas Asignadas</dt>
      <dd><span class="badge b-info">${op.empresas_count ?? 0} empresas</span></dd>

      <dt>Claves API Activas</dt>
      <dd><strong>${op.claves_activas ?? 0}</strong> claves en rotación</dd>

      <dt>Fecha de Registro</dt>
      <dd class="muted">${fechaHora(op.created_at)}</dd>
    </dl>

    <div class="actions" style="margin-top:16px">
      <button class="primary" onclick="document.getElementById('op-form').close()">Cerrar Ficha</button>
    </div>`;
  $('op-form').showModal();
}

/** Diálogo: editar datos del cliente (nombre / razón social) */
function abrirEditarOperador(operatorId, nombreActual) {
  $('opf-title').textContent = `Editar Cliente · ${operatorId}`;
  $('opf-body').innerHTML = `
    <p class="muted" style="margin-top:0">Actualiza los datos del cliente. El <strong>Cliente ID</strong> es inmutable para proteger las integraciones activas.</p>
    <dl class="kv">
      <dt><label>Cliente ID</label></dt>
      <dd>
        <input value="${esc(operatorId)}" disabled style="width:100%; opacity:0.7; background:var(--bg-subtle)">
        <span class="muted" style="font-size:11px">Identificador único del cliente (no modificable).</span>
      </dd>
      <dt><label for="opf-edit-nombre">Nombre / Razón Social</label></dt>
      <dd><input id="opf-edit-nombre" value="${esc(nombreActual || '')}" placeholder="p. ej. Hotel PMS S.A.C." style="width:100%"></dd>
    </dl>
    <p id="opf-edit-err" class="err-box" hidden></p>
    <div class="actions">
      <button class="primary" id="opf-edit-save">Guardar Cambios</button>
      <button onclick="document.getElementById('op-form').close()">Cancelar</button>
    </div>`;

  $('opf-edit-save').onclick = async () => {
    const nombre = $('opf-edit-nombre').value.trim();
    const err = $('opf-edit-err');
    if (!nombre) { err.hidden = false; err.textContent = 'El nombre no puede estar vacío.'; return; }
    err.hidden = true;
    $('opf-edit-save').disabled = true;
    try {
      await apiJson(`/operators/${operatorId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nombre }),
      });
      $('op-form').close();
      await cargarOperadores();
    } catch (e) {
      err.hidden = false; err.textContent = e.message; $('opf-edit-save').disabled = false;
    }
  };
  $('op-form').showModal();
}

/** Diálogo: alta de cliente (operator_id + nombre + plan). */
function abrirNuevoOperador() {
  $('opf-title').textContent = 'Nuevo Cliente';
  $('opf-body').innerHTML = `
    <p class="muted" style="margin-top:0">Un cliente (PMS, ERP, software o empresa) administra sus empresas y emite con su propia API key.</p>
    <dl class="kv">
      <dt><label for="opf-nombre">Nombre / Razón Social</label></dt>
      <dd><input id="opf-nombre" placeholder="p. ej. Hotel PMS S.A.C." style="width:100%"></dd>
      <dt><label for="opf-id">ID del cliente (Opcional)</label></dt>
      <dd>
        <input id="opf-id" placeholder="Dejar vacío para auto-generar (ej. cli_m3k29a1b8f4c20)" style="width:100%">
        <span class="muted" style="font-size:11px">Si se deja vacío, se generará un ID seguro aleatorio (estilo Stripe).</span>
      </dd>
      <dt><label for="opf-plan">Plan Inicial</label></dt>
      <dd>
        <select id="opf-plan" style="width:100%">
          <option value="free">Gratis · 100 créditos/mes</option>
          <option value="starter">Esencial · 1,000 créditos/mes (S/ 25)</option>
          <option value="pro">Emprendedor · 2,500 créditos/mes (S/ 69)</option>
          <option value="business">Experto · 7,500 créditos/mes (S/ 149)</option>
          <option value="enterprise">Corporativo · Ilimitado</option>
        </select>
      </dd>
    </dl>
    <p id="opf-err" class="err-box" hidden></p>
    <div class="actions">
      <button class="primary" id="opf-crear">Crear cliente</button>
      <button onclick="document.getElementById('op-form').close()">Cancelar</button>
    </div>`;
  $('opf-crear').onclick = async () => {
    const operator_id = $('opf-id').value.trim();
    const nombre = $('opf-nombre').value.trim();
    const plan_id = $('opf-plan').value;
    const err = $('opf-err');
    if (!nombre) { err.hidden = false; err.textContent = 'Completa el Nombre o Razón Social.'; return; }
    err.hidden = true;
    $('opf-crear').disabled = true;
    try {
      const payload = { nombre, plan_id };
      if (operator_id) payload.operator_id = operator_id;
      await apiJson('/operators', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      $('op-form').close();
      await cargarOperadores();
    } catch (e) {
      err.hidden = false; err.textContent = e.message; $('opf-crear').disabled = false;
    }
  };
  $('op-form').showModal();
}

/** Diálogo: Recargar Pack de Créditos Prepago e Historial */
async function abrirRecargaPacks(operatorId) {
  const op = (state.operadores || []).find((o) => o.operator_id === operatorId);
  if (!op) return;

  $('opf-title').textContent = `Créditos Prepago y Packs · ${op.nombre || operatorId}`;
  $('opf-body').innerHTML = `
    <p class="muted" style="margin-top:0">Compra de créditos sueltos sin suscripción mensual, o saldo de auxilio cuando el plan se queda corto.</p>
    
    <div style="background:var(--bg-subtle); border:1px solid var(--border); border-radius:10px; padding:12px 16px; margin-bottom:16px; display:flex; justify-content:space-between; align-items:center">
      <div>
        <div style="font-size:11px; text-transform:uppercase; color:var(--text-subtle); font-weight:700">Saldo Prepago Disponible</div>
        <div style="font-size:22px; font-weight:700; color:var(--ok)">${Number(op.creditos_prepago || 0).toLocaleString()} <span style="font-size:13px; font-weight:500; color:var(--text-muted)">créditos</span></div>
      </div>
      <div>
        <span class="badge b-info">Sin caducidad mensual</span>
      </div>
    </div>

    <h3 style="font-size:13.5px; margin:0 0 10px">Adquirir Pack de Créditos</h3>
    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:10px; margin-bottom:16px">
      <div style="border:1px solid var(--border); border-radius:10px; padding:12px; text-align:center; background:var(--bg-surface)">
        <div style="font-weight:700; font-size:13px">Pack 500</div>
        <div style="font-size:11px; color:var(--text-muted)">500 créditos</div>
        <div style="font-size:16px; font-weight:700; margin:6px 0; color:var(--primary)">S/ 25</div>
        <button class="primary btn-mini" style="width:100%" data-buy-pack="pack_500">Recargar</button>
      </div>
      <div style="border:1px solid var(--primary); border-radius:10px; padding:12px; text-align:center; background:var(--bg-surface); position:relative">
        <span style="position:absolute; top:-8px; right:10px; background:var(--primary); color:#fff; font-size:9.5px; padding:1px 6px; border-radius:999px; font-weight:700">Popular</span>
        <div style="font-weight:700; font-size:13px">Pack 1,500</div>
        <div style="font-size:11px; color:var(--text-muted)">1,500 créditos</div>
        <div style="font-size:16px; font-weight:700; margin:6px 0; color:var(--primary)">S/ 60</div>
        <button class="primary btn-mini" style="width:100%" data-buy-pack="pack_1500">Recargar</button>
      </div>
      <div style="border:1px solid var(--border); border-radius:10px; padding:12px; text-align:center; background:var(--bg-surface)">
        <div style="font-weight:700; font-size:13px">Pack 5,000</div>
        <div style="font-size:11px; color:var(--text-muted)">5,000 créditos</div>
        <div style="font-size:16px; font-weight:700; margin:6px 0; color:var(--primary)">S/ 150</div>
        <button class="primary btn-mini" style="width:100%" data-buy-pack="pack_5000">Recargar</button>
      </div>
    </div>

    <h3 style="font-size:13.5px; margin:16px 0 8px">Historial de Lotes / Recargas</h3>
    <div class="table-wrap" style="max-height:180px; overflow-y:auto">
      <table>
        <thead>
          <tr>
            <th>Fecha Recarga</th>
            <th>Pack</th>
            <th>Inicial</th>
            <th>Restante</th>
            <th>Estado</th>
          </tr>
        </thead>
        <tbody id="packs-list-body">
          <tr><td colspan="5" class="muted" style="text-align:center">Cargando historial de lotes...</td></tr>
        </tbody>
      </table>
    </div>

    <div class="actions" style="margin-top:16px">
      <button onclick="document.getElementById('op-form').close()">Cerrar</button>
    </div>`;

  // Cargar lista de packs
  try {
    const packs = await apiJson(`/operators/${operatorId}/packs`);
    const tbody = $('packs-list-body');
    if (tbody) {
      tbody.innerHTML = packs.map((p) => `<tr>
        <td>${fechaHora(p.fecha_recarga)}</td>
        <td><strong>${esc(p.nombre_pack)}</strong></td>
        <td>${p.creditos_iniciales}</td>
        <td><strong>${p.creditos_restantes}</strong></td>
        <td><span class="badge ${p.estado === 'DISPONIBLE' ? 'b-ok' : p.estado === 'AGOTADO' ? 'b-warn' : 'b-err'}">${esc(p.estado)}</span></td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted" style="text-align:center">Sin recargas prepago previas.</td></tr>';
    }
  } catch (_) {}

  // Handler para recargar pack
  for (const btn of $('opf-body').querySelectorAll('button[data-buy-pack]')) {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await apiJson(`/operators/${operatorId}/packs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pack_id: btn.dataset.buyPack }),
        });
        await cargarOperadores();
        await abrirRecargaPacks(operatorId);
      } catch (err) {
        mostrarError(err.message);
        btn.disabled = false;
      }
    };
  }

  $('op-form').showModal();
}

/** Diálogo: gestión de claves API de un operador. */
async function abrirClaves(operatorId) {
  const op = (state.operadores || []).find((o) => o.operator_id === operatorId);
  $('opf-title').textContent = `Claves · ${operatorId}`;
  $('opf-body').innerHTML = `
    <p class="muted" style="margin-top:0">${esc(op ? op.nombre : '')} — genera claves <code>skop_...</code>; cada una se muestra <strong>una sola vez</strong>.</p>
    <div class="actions">
      <input id="opf-label" placeholder="Etiqueta (opcional, p. ej. producción)" style="flex:1;min-width:200px">
      <button class="primary" id="opf-gen">Generar clave</button>
    </div>
    <div id="opf-nueva" class="err-box" style="background:var(--info-bg);color:var(--info)" hidden></div>
    <h2>Claves existentes</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>Prefijo</th><th>Etiqueta</th><th>Último uso</th><th>Creada</th><th>Estado</th><th></th></tr></thead>
      <tbody id="opf-keys"></tbody>
    </table></div>
    <div class="actions" style="margin-top:14px">
      <button onclick="document.getElementById('op-form').close()">Cerrar</button>
    </div>`;
  $('opf-gen').onclick = async () => {
    // label opcional: se omite del body si está vacío (zod rechaza null).
    const label = $('opf-label').value.trim();
    const payload = label ? { label } : {};
    $('opf-gen').disabled = true;
    try {
      const created = await apiJson(`/operators/${operatorId}/keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const caja = $('opf-nueva');
      caja.hidden = false;
      caja.innerHTML = `Clave creada. <strong>Cópiala ahora</strong>, no se volverá a mostrar:
        <pre style="margin:8px 0 0;user-select:all">${esc(created.key)}</pre>
        <button id="opf-copy" class="primary" style="margin-top:8px">Copiar</button>`;
      $('opf-copy').onclick = async () => {
        const ok = await copiar(created.key);
        const btn = $('opf-copy');
        if (ok) {
          const prev = btn.textContent;
          btn.textContent = '✓ Copiado';
          setTimeout(() => { btn.textContent = prev; }, 2000);
        } else {
          // Último recurso: selecciona la clave para que el usuario la copie.
          const pre = caja.querySelector('pre');
          if (pre) { const r = document.createRange(); r.selectNodeContents(pre);
            const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
          btn.textContent = 'No se pudo: pulsa ⌘C';
        }
      };
      $('opf-label').value = '';
      await renderClaves(operatorId);
    } catch (e) {
      const caja = $('opf-nueva'); caja.hidden = false;
      caja.style.background = 'var(--err-bg)'; caja.style.color = 'var(--err)';
      caja.textContent = e.message;
    } finally {
      $('opf-gen').disabled = false;
    }
  };
  $('op-form').showModal();
  await renderClaves(operatorId);
}

/** Pinta la tabla de claves dentro del diálogo. */
async function renderClaves(operatorId) {
  const keys = await apiJson(`/operators/${operatorId}/keys`);
  $('opf-keys').innerHTML = keys.map((k) => `<tr>
      <td><code>${esc(k.key_prefix)}…</code></td>
      <td>${esc(k.label || '—')}</td>
      <td class="muted">${fechaHora(k.last_used_at)}</td>
      <td class="muted">${fechaHora(k.created_at)}</td>
      <td>${k.revoked_at ? '<span class="badge b-warn">revocada</span>' : '<span class="badge b-ok">activa</span>'}</td>
      <td style="text-align:right">
        ${k.revoked_at ? '' : `
          <button data-revoca="${esc(k.id)}" title="Revocar clave" aria-label="Revocar clave" class="text-danger" style="padding:6px; min-width:32px; height:32px; border-radius:8px; border-color:var(--err-border); background:var(--err-bg); color:var(--err)">
            <iconify-icon icon="solar:trash-bin-trash-linear" style="font-size:16px"></iconify-icon>
          </button>
        `}
      </td>
    </tr>`).join('') || '<tr><td colspan="6" class="empty">Sin claves. Genera la primera.</td></tr>';

  // Revocar clave
  for (const btn of $('opf-keys').querySelectorAll('button[data-revoca]')) {
    btn.onclick = async () => {
      if (!confirm('¿Revocar esta clave? Dejará de validar de inmediato.')) return;
      try {
        btn.disabled = true;
        await api(`/operators/${operatorId}/keys/${btn.dataset.revoca}`, { method: 'DELETE' });
        await renderClaves(operatorId);
      } catch (e) { mostrarError(e.message); btn.disabled = false; }
    };
  }
}

/** Copia al portapapeles con fallback; devuelve true si lo logró. */
async function copiar(texto) {
  // API moderna (requiere contexto seguro + foco).
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(texto);
      return true;
    } catch (_) { /* cae al fallback */ }
  }
  // Fallback legacy: funciona en cualquier contexto (p. ej. dentro de un dialog).
  try {
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

/* ---------- reasignar empresa ---------- */
function abrirReasignar(tenantId, razonSocial, opActualId) {
  const ops = state.operadores || [];
  if (!ops.length) { mostrarError('No hay operadores. Crea uno primero en la pestaña Operadores.'); return; }
  $('rea-body').innerHTML = `
    <p style="margin-top:0">Mueve <strong>${esc(razonSocial)}</strong> a otro operador. El token de emisión de la empresa no cambia: el ERP del cliente sigue funcionando sin interrupción.</p>
    <dl class="kv">
      <dt><label for="rea-op">Operador destino</label></dt>
      <dd>
        <select id="rea-op" style="width:100%">
          ${ops.map((o) => `<option value="${esc(o.operator_id)}" ${o.operator_id === opActualId ? 'selected' : ''}>${esc(o.nombre)} (${esc(o.operator_id)})</option>`).join('')}
        </select>
      </dd>
    </dl>
    <p id="rea-err" class="err-box" hidden></p>
    <div class="actions">
      <button class="primary" id="rea-ok">Reasignar</button>
      <button onclick="document.getElementById('reasignar').close()">Cancelar</button>
    </div>`;
  $('rea-ok').onclick = async () => {
    const operator_id = $('rea-op').value;
    $('rea-ok').disabled = true;
    try {
      await apiJson(`/companies/${tenantId}/reassign`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operator_id }),
      });
      $('reasignar').close();
      await refrescar();
    } catch (e) {
      const err = $('rea-err'); err.hidden = false; err.textContent = e.message; $('rea-ok').disabled = false;
    }
  };
  $('reasignar').showModal();
}

/* ---------- detalle ---------- */
async function abrirDetalle(id) {
  const d = await apiJson('/admin/documents/' + id);
  $('d-title').textContent = `${d.comprobante} · ${d.razon_social}`;

  const notas = (d.sunat_notes || []).map((n) => `<li>${esc(n)}</li>`).join('');
  const puedeReintentar = !String(d.state).startsWith('ACEPTADO') && ['01', '03', '07', '08', '20', '40'].includes(d.tipo_comprobante);

  $('d-body').innerHTML = `
    <dl class="kv">
      <dt>Estado</dt><dd>${badge(d.state)}</dd>
      <dt>Respuesta SUNAT</dt><dd>${esc(d.sunat_code ?? '—')} · ${esc(d.sunat_description || '—')}</dd>
      ${notas ? `<dt>Observaciones</dt><dd><ul style="margin:0;padding-left:18px">${notas}</ul></dd>` : ''}
      ${d.last_error ? `<dt>Último error</dt><dd class="muted">${esc(d.last_error)}</dd>` : ''}
      <dt>Empresa</dt><dd>${esc(d.razon_social)} · ${esc(d.ruc)}</dd>
      <dt>Cliente</dt><dd>${esc(d.cliente || '—')} · ${esc(d.cliente_num_doc || '')}</dd>
      <dt>Fecha de emisión</dt><dd>${fecha(d.fecha_emision)}</dd>
      <dt>Total</dt><dd>${money(d.monto_total, d.moneda)}</dd>
      ${d.ticket ? `<dt>Ticket</dt><dd>${esc(d.ticket)}</dd>` : ''}
      <dt>Reintentos</dt><dd>${d.retry_count}</dd>
      <dt>Archivo</dt><dd>${esc(d.nombre_archivo)}</dd>
    </dl>
    <div class="actions">
      ${['xml', 'cdr', 'pdf'].map((t) => d.files[t]
        ? `<button data-file="${t}" data-id="${esc(d.id)}">Descargar ${t.toUpperCase()}</button>`
        : `<button disabled>Sin ${t.toUpperCase()}</button>`).join('')}
      ${puedeReintentar ? `<button class="primary" id="d-retry" data-id="${esc(d.id)}">Reintentar envío</button>` : ''}
    </div>
    <div id="d-retry-msg"></div>
    <h2>Payload enviado</h2>
    <pre>${esc(JSON.stringify(d.payload, null, 2))}</pre>`;

  for (const btn of $('d-body').querySelectorAll('button[data-file]')) {
    btn.onclick = async () => {
      try {
        const res = await api(`/admin/documents/${btn.dataset.id}/${btn.dataset.file}`);
        const url = URL.createObjectURL(await res.blob());
        window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      } catch (e) { mostrarError(e.message); }
    };
  }

  const retry = $('d-retry');
  if (retry) {
    retry.onclick = async () => {
      retry.disabled = true;
      retry.textContent = 'Enviando a SUNAT…';
      try {
        const r = await apiJson(`/admin/documents/${retry.dataset.id}/retry`, { method: 'POST' });
        $('d-retry-msg').innerHTML = `<div class="err-box" style="background:var(--info-bg);color:var(--info)">
          Resultado: ${badge(r.state)} ${esc(r.code ?? '')} ${esc(r.description ?? '')}</div>`;
        await refrescar();
      } catch (e) {
        $('d-retry-msg').innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
      } finally {
        retry.disabled = false;
        retry.textContent = 'Reintentar envío';
      }
    };
  }

  $('detalle').showModal();
}

/* ---------- APEXCHARTS DASHBOARD ---------- */
const charts = {
  tendencia: null,
  tipos: null,
  tasa: null,
  empresas: null,
};

const TIPO_NOMBRES = {
  '01': 'Factura',
  '03': 'Boleta',
  '07': 'Nota de Crédito',
  '08': 'Nota de Débito',
  '09': 'Guía de Remisión',
  '20': 'Retención',
  '40': 'Percepción',
};

function getChartTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function renderCharts(data) {
  if (typeof ApexCharts === 'undefined') return;

  const currentTheme = getChartTheme();
  const isDark = currentTheme === 'dark';
  const textColor = isDark ? '#94a3b8' : '#64748b';
  const gridBorderColor = isDark ? '#1f293d' : '#e2e8f0';

  // 1. TENDENCIA DIARIA (Area Spline)
  const tendenciaData = data.tendenciaDiaria || [];
  const fechas = tendenciaData.map((d) => d.fecha);
  const aceptadosSeries = tendenciaData.map((d) => d.aceptados);
  const rechazadosSeries = tendenciaData.map((d) => d.rechazados);

  const optsTendencia = {
    series: [
      { name: 'Aceptados SUNAT', data: aceptadosSeries },
      { name: 'Rechazados / Error', data: rechazadosSeries },
    ],
    chart: {
      type: 'area',
      height: 270,
      toolbar: { show: false },
      fontFamily: 'inherit',
      background: 'transparent',
    },
    colors: ['#059669', '#dc2626'],
    dataLabels: { enabled: false },
    stroke: { curve: 'smooth', width: 2.5 },
    fill: {
      type: 'gradient',
      gradient: {
        shadeIntensity: 1,
        opacityFrom: 0.35,
        opacityTo: 0.05,
        stops: [0, 90, 100],
      },
    },
    xaxis: {
      categories: fechas,
      labels: {
        style: { colors: textColor, fontSize: '11px' },
        rotate: -30,
        rotateAlways: fechas.length > 7,
      },
      axisBorder: { color: gridBorderColor },
      axisTicks: { color: gridBorderColor },
    },
    yaxis: {
      labels: {
        style: { colors: textColor, fontSize: '11px' },
        formatter: (v) => Math.round(v),
      },
    },
    grid: {
      borderColor: gridBorderColor,
      strokeDashArray: 4,
      padding: { left: 10, right: 10, bottom: 0 },
    },
    tooltip: {
      theme: currentTheme,
      shared: true,
      intersect: false,
    },
    legend: {
      position: 'top',
      horizontalAlign: 'right',
      labels: { colors: textColor },
      markers: { radius: 12 },
    },
    noData: {
      text: 'Sin comprobantes en el periodo',
      style: { color: textColor, fontSize: '13px' },
    },
  };

  if (charts.tendencia) {
    charts.tendencia.updateOptions({
      series: optsTendencia.series,
      xaxis: { categories: fechas },
      theme: { mode: currentTheme },
    });
  } else {
    const el = $('chart-tendencia');
    if (el) {
      charts.tendencia = new ApexCharts(el, optsTendencia);
      charts.tendencia.render();
    }
  }

  // 2. POR TIPO DE COMPROBANTE (Donut)
  const tiposData = data.porTipo || [];
  const tiposLabels = tiposData.map((t) => TIPO_NOMBRES[t.tipo] || `Tipo ${t.tipo}`);
  const tiposSeries = tiposData.map((t) => t.cantidad);

  const optsTipos = {
    series: tiposSeries.length ? tiposSeries : [1],
    labels: tiposSeries.length ? tiposLabels : ['Sin datos'],
    chart: {
      type: 'donut',
      height: 270,
      fontFamily: 'inherit',
      background: 'transparent',
    },
    colors: ['#2563eb', '#059669', '#d97706', '#dc2626', '#8b5cf6', '#06b6d4'],
    dataLabels: { enabled: tiposSeries.length > 0 },
    legend: {
      position: 'bottom',
      labels: { colors: textColor },
      fontSize: '11px',
    },
    stroke: { show: false },
    plotOptions: {
      pie: {
        donut: {
          size: '72%',
          labels: {
            show: true,
            total: {
              show: true,
              label: 'Total',
              color: textColor,
              formatter: () => tiposSeries.reduce((a, b) => a + b, 0),
            },
            value: {
              color: isDark ? '#ffffff' : '#0f172a',
              fontSize: '20px',
              fontWeight: 700,
            },
          },
        },
      },
    },
    tooltip: { theme: currentTheme },
  };

  if (charts.tipos) {
    charts.tipos.updateOptions({
      series: optsTipos.series,
      labels: optsTipos.labels,
      theme: { mode: currentTheme },
    });
  } else {
    const el = $('chart-tipos');
    if (el) {
      charts.tipos = new ApexCharts(el, optsTipos);
      charts.tipos.render();
    }
  }

  // 3. TASA DE ENTREGA SUNAT (RadialBar / Gauge)
  const totalDocs = data.porEstado?.reduce((a, e) => a + e.cantidad, 0) || 0;
  const aceptadosDocs = (data.porEstado?.find((e) => e.state === 'ACEPTADO')?.cantidad || 0) +
                        (data.porEstado?.find((e) => e.state === 'ACEPTADO_CON_OBSERVACIONES')?.cantidad || 0);
  const porcentaje = totalDocs > 0 ? Number(((aceptadosDocs / totalDocs) * 100).toFixed(1)) : 100;

  const optsTasa = {
    series: [porcentaje],
    chart: {
      type: 'radialBar',
      height: 270,
      fontFamily: 'inherit',
      background: 'transparent',
    },
    plotOptions: {
      radialBar: {
        startAngle: -135,
        endAngle: 135,
        hollow: {
          size: '70%',
          background: 'transparent',
        },
        track: {
          background: isDark ? '#1f293d' : '#e2e8f0',
          strokeWidth: '100%',
        },
        dataLabels: {
          name: {
            show: true,
            fontSize: '12px',
            color: textColor,
            offsetY: 20,
          },
          value: {
            offsetY: -15,
            fontSize: '26px',
            fontWeight: 700,
            color: porcentaje >= 90 ? '#059669' : porcentaje >= 70 ? '#d97706' : '#dc2626',
            formatter: (val) => `${val}%`,
          },
        },
      },
    },
    fill: {
      colors: [porcentaje >= 90 ? '#059669' : porcentaje >= 70 ? '#d97706' : '#dc2626'],
    },
    stroke: { dashArray: 3 },
    labels: ['Aceptación SUNAT'],
  };

  if (charts.tasa) {
    charts.tasa.updateOptions({
      series: optsTasa.series,
      fill: optsTasa.fill,
      plotOptions: optsTasa.plotOptions,
      theme: { mode: currentTheme },
    });
  } else {
    const el = $('chart-tasa');
    if (el) {
      charts.tasa = new ApexCharts(el, optsTasa);
      charts.tasa.render();
    }
  }

  // 4. TOP EMPRESAS POR FACTURACIÓN (Barra Horizontal)
  const topEmp = data.topEmpresas || [];
  const empLabels = topEmp.map((e) => (e.razon_social || e.ruc).length > 20 ? (e.razon_social || e.ruc).slice(0, 18) + '…' : (e.razon_social || e.ruc));
  const empSeries = topEmp.map((e) => e.monto);

  const optsEmpresas = {
    series: [{ name: 'Monto Total Facturado', data: empSeries }],
    chart: {
      type: 'bar',
      height: 270,
      toolbar: { show: false },
      fontFamily: 'inherit',
      background: 'transparent',
    },
    plotOptions: {
      bar: {
        horizontal: true,
        borderRadius: 4,
        barHeight: '55%',
        distributed: false,
      },
    },
    colors: ['#3b82f6'],
    dataLabels: {
      enabled: true,
      textAnchor: 'start',
      style: { colors: ['#ffffff'], fontSize: '11px', fontWeight: 600 },
      formatter: (val) => val > 0 ? `S/ ${val.toLocaleString('es-PE', { maximumFractionDigits: 0 })}` : '',
      offsetX: 4,
    },
    xaxis: {
      categories: empLabels,
      labels: {
        style: { colors: textColor, fontSize: '11px' },
        formatter: (v) => `S/ ${Number(v).toLocaleString('es-PE', { maximumFractionDigits: 0 })}`,
      },
      axisBorder: { color: gridBorderColor },
      axisTicks: { color: gridBorderColor },
    },
    yaxis: {
      labels: {
        style: { colors: textColor, fontSize: '11px' },
      },
    },
    grid: {
      borderColor: gridBorderColor,
      strokeDashArray: 4,
      padding: { top: 0, right: 15, bottom: 0, left: 10 },
    },
    tooltip: {
      theme: currentTheme,
      y: {
        formatter: (val) => `PEN ${Number(val).toLocaleString('es-PE', { minimumFractionDigits: 2 })}`,
      },
    },
    noData: {
      text: 'Sin facturación registrada',
      style: { color: textColor, fontSize: '13px' },
    },
  };

  if (charts.empresas) {
    charts.empresas.updateOptions({
      series: optsEmpresas.series,
      xaxis: { categories: empLabels },
      theme: { mode: currentTheme },
    });
  } else {
    const el = $('chart-empresas');
    if (el) {
      charts.empresas = new ApexCharts(el, optsEmpresas);
      charts.empresas.render();
    }
  }
}

// Sincronizar tema de ApexCharts cuando cambie claro/oscuro
window.addEventListener('themechange', (e) => {
  const nextTheme = e.detail?.theme || getChartTheme();
  for (const c of Object.values(charts)) {
    if (c) {
      c.updateOptions({ theme: { mode: nextTheme } });
    }
  }
});

const TAB_META = {
  dashboard: {
    category: 'Principal',
    label: 'Dashboard',
    title: 'Dashboard Analítico',
    desc: 'Métricas de facturación, estado SUNAT y analítica en tiempo real.',
  },
  docs: {
    category: 'Operaciones',
    label: 'Comprobantes',
    title: 'Comprobantes Electrónicos',
    desc: 'Auditoría, descarga de XML/CDR/PDF y estado de comprobantes emitidos.',
  },
  resumenes: {
    category: 'Operaciones',
    label: 'Resúmenes y Bajas',
    title: 'Resúmenes Diarios y Comunicaciones de Baja',
    desc: 'Monitoreo de tickets de boletas consolidadas y anulaciones ante SUNAT.',
  },
  cola: {
    category: 'Sistema',
    label: 'Cola de Tareas',
    title: 'Cola de Tareas BullMQ',
    desc: 'Estado del procesamiento en segundo plano, reintentos y trabajos fallidos.',
  },
  empresas: {
    category: 'Gestión',
    label: 'Empresas',
    title: 'Empresas Multitenant',
    desc: 'Empresas dadas de alta en la plataforma, certificados digitales y credenciales SOL.',
  },
  operadores: {
    category: 'Gestión',
    label: 'Clientes',
    title: 'Clientes Integradores (PMS / ERP / Empresas)',
    desc: 'Gestión de software houses aliadas, planes de créditos contratados y claves API maestras.',
  },
  errores: {
    category: 'Sistema',
    label: 'Errores',
    title: 'Registro de Últimos Errores',
    desc: 'Historial de comprobantes con respuesta de rechazo o excepciones técnicas.',
  },
};

/* ---------- navegación ---------- */
function activarTab(tab) {
  for (const b of document.querySelectorAll('.sidebar-nav .nav-item')) {
    b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  }
  for (const s of ['dashboard', 'docs', 'resumenes', 'cola', 'empresas', 'operadores', 'errores']) {
    const el = $('tab-' + s);
    if (el) el.hidden = s !== tab;
  }
  
  const meta = TAB_META[tab] || { category: 'Sección', label: tab, title: tab, desc: '' };
  
  const topbarTitle = $('page-title');
  if (topbarTitle) topbarTitle.textContent = meta.title;

  const bcCategory = $('bc-category');
  if (bcCategory) bcCategory.textContent = meta.category;

  const bcCurrent = $('bc-current');
  if (bcCurrent) bcCurrent.textContent = meta.label;

  const contentTitle = $('content-title');
  if (contentTitle) contentTitle.textContent = meta.title;

  const contentDesc = $('content-desc');
  if (contentDesc) contentDesc.textContent = meta.desc;

  if (tab === 'dashboard') {
    // Forzar recalculo de dimensiones para ApexCharts si el tab estaba oculto
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
    }, 50);
  }
  if (tab === 'cola') cargarCola().catch((e) => mostrarError(e.message));
  if (tab === 'operadores') cargarOperadores().catch((e) => mostrarError(e.message));
  // Si está en pantalla móvil, cerrar el drawer automáticamente al elegir una opción
  if (typeof toggleSidebar === 'function' && window.innerWidth <= 900) {
    toggleSidebar(false);
  }
}

async function refrescar() {
  mostrarError('');
  try {
    // Cargar operadores (ligero) en cada refresco para que el select de
    // reasignación siempre tenga datos, y refrescar la pestaña si está abierta.
    state.operadores = await apiJson('/operators');
    if (!$('tab-operadores').hidden) await cargarOperadores();
    await Promise.all([cargarOverview(), cargarDocumentos()]);
    if (!$('tab-cola').hidden) await cargarCola();
    $('stamp').textContent = 'Actualizado ' + new Date().toLocaleTimeString('es-PE');
  } catch (e) {
    mostrarError(e.message);
  }
}

function salir() {
  localStorage.removeItem('sunat_admin_key');
  state.key = '';
  $('app').hidden = true;
  $('gate').hidden = false;
}

async function entrar(key) {
  state.key = key;
  const res = await fetch(API + '/admin/overview', { headers: { 'x-api-key': key } });
  if (!res.ok) throw new Error('Clave maestra inválida');
  localStorage.setItem('sunat_admin_key', key);
  $('gate').hidden = true;
  $('app').hidden = false;
  activarTab('dashboard');
  await refrescar();
}

$('gate-btn').onclick = async () => {
  try {
    $('gate-err').hidden = true;
    await entrar($('gate-key').value.trim());
  } catch (e) {
    $('gate-err').hidden = false;
    $('gate-err').textContent = e.message;
  }
};
$('gate-key').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('gate-btn').click(); });
$('logout').onclick = salir;
$('refresh').onclick = refrescar;
$('op-nuevo').onclick = abrirNuevoOperador;
$('buscar').onclick = () => { state.offset = 0; cargarDocumentos().catch((e) => mostrarError(e.message)); };
$('f-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('buscar').click(); });
const btnLimpiar = $('limpiar-filtros');
if (btnLimpiar) {
  btnLimpiar.onclick = () => {
    $('f-q').value = '';
    $('f-state').value = '';
    $('f-tipo').value = '';
    state.offset = 0;
    cargarDocumentos().catch((e) => mostrarError(e.message));
  };
}
for (const id of ['f-tenant', 'f-desde', 'f-hasta', 'f-state', 'f-tipo']) {
  $(id).onchange = () => { state.offset = 0; refrescar(); };
}
$('prev').onclick = () => { state.offset = Math.max(0, state.offset - state.limit); cargarDocumentos(); };
$('next').onclick = () => { state.offset += state.limit; cargarDocumentos(); };
$('auto').onchange = (e) => {
  clearInterval(state.timer);
  if (e.target.checked) state.timer = setInterval(refrescar, 30000);
};
for (const b of document.querySelectorAll('.sidebar-nav .nav-item[data-tab]')) {
  b.onclick = () => activarTab(b.dataset.tab);
}

if (state.key) {
  entrar(state.key).catch(() => salir());
} else {
  $('gate').hidden = false;
}
// Sincronizar texto de toggle theme al iniciar
(function syncThemeUI() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  if (typeof updateThemeIcon === 'function') updateThemeIcon(current);
})();
