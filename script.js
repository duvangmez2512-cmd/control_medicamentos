/**
 * LabControl - lógica de la aplicación.
 *
 * Módulos, en orden de dependencia:
 *   1. Util       → helpers puros (DOM, saneamiento, fechas, diálogos).
 *   2. Calendar   → calendario mensual para elegir la fecha de reclamo.
 *   3. Schedule   → selector de horarios con chips.
 *   4. Storage    → lectura/escritura de localStorage.
 *   5. Metrics    → cálculos de stock, reclamos y próxima toma.
 *   6. Mailer     → cuerpo y URL mailto usando el destinatario configurable.
 *   7. UI         → pintado de pantalla; no modifica el estado.
 *   8. App        → controlador: estado, eventos y flujo de render.
 *
 * Todo vive dentro de un IIFE principal para no contaminar el scope global.
 */
(function () {
  "use strict";

  /** Clave bajo la que se guarda todo el estado en localStorage. */
  const STORAGE_KEY = "labcontrol.medicamentos.v1";

  /** Destinatario inicial; el usuario puede cambiarlo desde el panel de correo. */
  const EMAIL_TO = "duvangmez2512@gmail.com";

  /** Patrón aceptado para una hora "HH:MM" en formato de 24 horas. */
  const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

  /* ==========================================================
     1. MÓDULO Util
     Funciones auxiliares que no conocen el estado de la app.
     ========================================================== */
  const Util = (function () {
    /** Atajo para obtener un elemento por su id. */
    const byId = (id) => document.getElementById(id);

    /**
     * Escapa caracteres especiales antes de insertar texto con innerHTML.
     * Impide que un nombre escrito por el usuario se interprete como HTML.
     */
    const escapeHtml = (value) =>
      String(value == null ? "" : value).replace(/[&<>"']/g, (char) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[char]);

    /**
     * Redondea a dos decimales.
     * Evita errores típicos de coma flotante como 0.30000000000000004.
     */
    const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

    /**
     * Formatea números con convenciones regionales de español.
     * @param {number} value Valor a mostrar.
     * @param {number} decimals Decimales máximos permitidos.
     */
    const formatNumber = (value, decimals) =>
      new Intl.NumberFormat("es-ES", {
        maximumFractionDigits: decimals == null ? 0 : decimals
      }).format(Number(value) || 0);

    /**
     * Convierte "AAAA-MM-DD" a un Date local.
     * Se arma manualmente porque new Date("AAAA-MM-DD") se interpreta como UTC
     * y puede desplazar el día según la zona horaria del usuario.
     */
    const parseDate = (iso) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return null;
      const parts = String(iso).split("-").map(Number);
      const date = new Date(parts[0], parts[1] - 1, parts[2]);
      return Number.isNaN(date.getTime()) ? null : date;
    };

    /** Convierte un Date local a "AAAA-MM-DD" con ceros a la izquierda. */
    const toISO = (date) => [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0")
    ].join("-");

    /**
     * Representa una fecha como número entero de días.
     * Date.UTC elimina la influencia del horario de verano al comparar fechas.
     */
    const dayNumber = (date) =>
      Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);

    /** Fecha corta para etiquetas: "3 dic". */
    const formatShortDate = (date) =>
      date ? new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short" }).format(date) : "—";

    /** Fecha larga para el correo: "sábado, 28 de noviembre de 2026". */
    const formatLongDate = (date) =>
      new Intl.DateTimeFormat("es-ES", { weekday: "long", day: "numeric", month: "long" }).format(date);

    /** Genera un id único sin depender de crypto.randomUUID() en file://. */
    const uid = () =>
      Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 9);

    /** Elige singular o plural según la cantidad. */
    const plural = (count, singular, pluralForm) => (count === 1 ? singular : pluralForm);

    /**
     * Abre un diálogo con showModal si existe.
     * Si el navegador es antiguo o showModal falla, usa el atributo open.
     * Este fallback evita que el botón "Nuevo medicamento" parezca no funcionar.
     */
    const openDialog = (dialog) => {
      if (!dialog) return;
      try {
        if (typeof dialog.showModal === "function") {
          dialog.showModal();
          return;
        }
      } catch (error) {
        // El diálogo ya estaba abierto: el fallback de abajo es inofensivo.
      }
      dialog.setAttribute("open", "");
    };

    /** Cierra un diálogo usando close() o, como respaldo, quitando el atributo open. */
    const closeDialog = (dialog) => {
      if (!dialog) return;
      try {
        if (typeof dialog.close === "function") {
          dialog.close();
          return;
        }
      } catch (error) {
        // Si close() falla, se retira el atributo directamente.
      }
      dialog.removeAttribute("open");
    };

    return {
      byId,
      escapeHtml,
      round,
      formatNumber,
      parseDate,
      toISO,
      dayNumber,
      formatShortDate,
      formatLongDate,
      uid,
      plural,
      openDialog,
      closeDialog
    };
  })();

  /* ==========================================================
     2. MÓDULO Calendar
     Calendario mensual propio, sin librerías externas.
     Mantiene dos valores:
       - selected: ISO elegido o vacío.
       - viewDate: primer día del mes que se está mostrando.
     ========================================================== */
  const Calendar = (function () {
    let viewDate = new Date();
    let selected = "";

    /** Etiqueta del mes en español, con la primera letra en mayúscula. */
    const monthLabel = (date) => {
      const text = new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric" }).format(date);
      return text.charAt(0).toUpperCase() + text.slice(1);
    };

    /**
     * Prepara el calendario para una fecha concreta SIN abrirlo.
     * Si la fecha está vacía, se muestra el mes actual pero no se selecciona día.
     */
    const prepare = (elements, iso) => {
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""));
      selected = valid ? String(iso) : "";
      elements.fClaimDate.value = selected;

      const parsed = valid ? Util.parseDate(selected) : null;
      viewDate = parsed
        ? new Date(parsed.getFullYear(), parsed.getMonth(), 1)
        : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    };

    /**
     * Pinta la rejilla de 42 casillas (6 semanas).
     * Cada casilla lleva data-iso con la fecha completa.
     */
    const render = (elements) => {
      elements.calMonthLabel.textContent = monthLabel(viewDate);

      const year = viewDate.getFullYear();
      const month = viewDate.getMonth();
      const first = new Date(year, month, 1);

      // getDay(): 0=domingo. Se reordena para que la semana empiece en lunes.
      const offset = (first.getDay() + 6) % 7;
      const start = new Date(year, month, 1 - offset);
      const todayISO = Util.toISO(new Date());

      let html = "";
      for (let index = 0; index < 42; index += 1) {
        const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
        const iso = Util.toISO(date);
        const classes = [];

        if (date.getMonth() !== month) classes.push("is-outside");
        if (iso === todayISO) classes.push("is-today");
        if (iso === selected) classes.push("is-selected");

        html += '<button type="button" class="calendar-day ' + classes.join(" ").trim() + '"' +
          ' data-iso="' + iso + '" aria-pressed="' + (iso === selected) + '">' +
          date.getDate() + "</button>";
      }

      elements.calendarGrid.innerHTML = html;
    };

    /** Muestra el widget y actualiza aria-expanded del botón que lo abre. */
    const open = (elements, iso) => {
      if (iso !== undefined) prepare(elements, iso);
      elements.calendarWidget.hidden = false;
      elements.calendarToggle.setAttribute("aria-expanded", "true");
      render(elements);
    };

    /** Oculta el widget. */
    const close = (elements) => {
      elements.calendarWidget.hidden = true;
      elements.calendarToggle.setAttribute("aria-expanded", "false");
    };

    /** Alterna entre abierto y cerrado. */
    const toggle = (elements) => {
      if (elements.calendarWidget.hidden) open(elements);
      else close(elements);
    };

    /** Cambia de mes y vuelve a pintar. */
    const shiftMonth = (elements, delta) => {
      viewDate = new Date(viewDate.getFullYear(), viewDate.getMonth() + delta, 1);
      render(elements);
    };

    /**
     * Conecta los eventos del calendario.
     * onPick recibe el ISO elegido para quien quiera reaccionar fuera del módulo.
     */
    const mount = (elements, onPick) => {
      elements.calendarToggle.addEventListener("click", () => toggle(elements));

      elements.calPrev.addEventListener("click", () => shiftMonth(elements, -1));
      elements.calNext.addEventListener("click", () => shiftMonth(elements, 1));

      // "Ir a hoy" selecciona el día actual pero deja el calendario abierto.
      elements.calToday.addEventListener("click", () => {
        const todayISO = Util.toISO(new Date());
        selected = todayISO;
        elements.fClaimDate.value = todayISO;
        prepare(elements, todayISO);
        render(elements);
        if (onPick) onPick(todayISO);
      });

      elements.calClose.addEventListener("click", () => close(elements));

      // Delegación: un solo listener para las 42 casillas.
      elements.calendarGrid.addEventListener("click", (event) => {
        const button = event.target.closest("button[data-iso]");
        if (!button) return;

        selected = button.dataset.iso;
        elements.fClaimDate.value = selected;
        render(elements);
        close(elements);
        if (onPick) onPick(selected);
      });
    };

    return { prepare, render, open, close, toggle, mount };
  })();

  /* ==========================================================
     3. MÓDULO Schedule
     Convierte una lista de horas en chips y mantiene #fHorarios.
     ========================================================== */
  const Schedule = (function () {
    /** Array interno de horas ordenadas, por ejemplo ["07:00", "22:00"]. */
    let times = [];

    /** Valida una hora y la devuelve limpia; si no es válida devuelve "". */
    const cleanTime = (value) => {
      const text = String(value == null ? "" : value).trim();
      return TIME_PATTERN.test(text) ? text : "";
    };

    /** Agrega una hora si es válida y no estaba repetida. */
    const add = (value) => {
      const time = cleanTime(value);
      if (!time || times.includes(time)) return false;
      times.push(time);
      times.sort();
      return true;
    };

    /** Carga las horas desde el texto guardado en localStorage. */
    const setFromString = (text) => {
      times = [];
      String(text || "")
        .split(",")
        .map(cleanTime)
        .filter(Boolean)
        .forEach(add);
      return times.slice();
    };

    /** Quita la hora situada en una posición de la lista. */
    const removeAt = (index) => {
      if (index >= 0 && index < times.length) times.splice(index, 1);
    };

    /** Pinta los chips con su botón para eliminar. */
    const renderChips = (elements) => {
      if (!times.length) {
        elements.timeChips.innerHTML = '<span class="time-empty">Sin horarios definidos</span>';
        return;
      }

      elements.timeChips.innerHTML = times.map((time, index) =>
        '<span class="time-chip">⏰ ' + Util.escapeHtml(time) +
        '<button type="button" data-remove-time="' + index + '" aria-label="Quitar hora ' +
        Util.escapeHtml(time) + '">×</button></span>'
      ).join("");
    };

    /** Escribe el texto final en el campo oculto y repinta los chips. */
    const sync = (elements) => {
      elements.fHorarios.value = times.join(", ");
      renderChips(elements);
    };

    /** Conecta el botón de agregar, la tecla Enter y la eliminación de chips. */
    const mount = (elements) => {
      const addCurrent = () => {
        const added = add(elements.fTime.value);
        elements.timeHint.textContent = added
          ? "Hora agregada. Puedes registrar varias."
          : "Elige una hora válida (HH:MM) que no esté repetida.";
        if (added) elements.fTime.value = "";
        sync(elements);
      };

      elements.addTimeBtn.addEventListener("click", addCurrent);

      elements.fTime.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          addCurrent();
        }
      });

      elements.timeChips.addEventListener("click", (event) => {
        const button = event.target.closest("button[data-remove-time]");
        if (!button) return;
        removeAt(Number(button.dataset.removeTime));
        elements.timeHint.textContent = "Hora eliminada.";
        sync(elements);
      });

      renderChips(elements);
    };

    return { add, setFromString, removeAt, renderChips, sync, mount };
  })();

  /* ==========================================================
     4. MÓDULO Storage
     Único responsable de leer, validar y escribir localStorage.
     ========================================================== */
  const Storage = (function () {
    /** Ajustes por defecto; se fusionan con los guardados si faltan claves. */
    const defaultSettings = () => ({
      theme: "day",              // Tema inicial: claro.
      emailTo: EMAIL_TO,         // Destinatario configurable de los avisos.
      threshold: 80,             // Alerta cuando se consuma el 80 % o más.
      autoEmail: false,          // El correo automático es opt-in.
      lastEmailDate: "",         // Último día en que se abrió el correo automáticamente.
      lastAlertSignature: ""     // Firma de los avisos ya notificados.
    });

    /**
     * Valida y normaliza una dirección de correo.
     * Devuelve "" si no es válida para que quien llama decida cómo avisar.
     */
    const normalizeEmail = (value) => {
      const text = String(value == null ? "" : value).trim().toLowerCase();
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) && text.length <= 120 ? text : "";
    };

    /**
     * Normaliza un medicamento crudo.
     * Se usa al cargar y al guardar para que los datos siempre tengan la misma forma.
     */
    const normalizeMed = (raw) => {
      const data = raw && typeof raw === "object" ? raw : {};

      // Cantidad de referencia del lote; nunca negativa.
      const initial = Math.max(0, Util.round(data.initial));

      // La restante se limita a "initial" para que el porcentaje no sea negativo.
      const remaining = Math.min(initial, Math.max(0, Util.round(data.remaining)));

      return {
        // El ID se conserva: es la identidad estable del medicamento.
        id: String(data.id || Util.uid()),

        // Textos recortados para evitar entradas excesivamente largas.
        nombre: String(data.nombre || "").trim().slice(0, 80),
        unit: String(data.unit || "comprimidos"),

        initial,
        remaining,

        // Dosis mínima de 0.1 para no registrar tomas de cero.
        dose: Math.max(0.1, Util.round(data.dose) || 1),

        horarios: String(data.horarios || "").slice(0, 120),
        ayunas: Boolean(data.ayunas),
        via: String(data.via || "Oral"),
        disolucion: String(data.disolucion || "").slice(0, 240),
        indicaciones: String(data.indicaciones || "").slice(0, 240),

        // Solo se acepta una fecha con formato ISO estricto.
        claimDate: /^\d{4}-\d{2}-\d{2}$/.test(String(data.claimDate || "")) ? String(data.claimDate) : "",

        // El reclamo se repite como mínimo cada día.
        claimEvery: Math.max(1, Math.round(Number(data.claimEvery) || 30))
      };
    };

    /** Estado vacío usado en el primer arranque o si los datos son inválidos. */
    const defaultState = () => ({ version: 1, meds: [], settings: defaultSettings() });

    /**
     * Lee el estado desde localStorage.
     * Nunca lanza errores: si algo falla devuelve un estado limpio.
     */
    const load = () => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return defaultState();

        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return defaultState();

        // Object.assign parte de los defaults y sobrescribe solo las claves guardadas.
        const settings = Object.assign(defaultSettings(), parsed.settings || {});

        // Un correo inválido guardado a mano vuelve al destinatario original.
        settings.emailTo = normalizeEmail(settings.emailTo) || EMAIL_TO;

        return {
          version: 1,
          meds: Array.isArray(parsed.meds) ? parsed.meds.map(normalizeMed) : [],
          settings
        };
      } catch (error) {
        console.warn("No se pudo leer el almacenamiento local.", error);
        return defaultState();
      }
    };

    /**
     * Guarda el estado completo.
     * Devuelve true o false para que App avise si el navegador bloquea el almacenamiento.
     */
    const save = (state) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        return true;
      } catch (error) {
        console.warn("No se pudo guardar en el almacenamiento local.", error);
        return false;
      }
    };

    return { load, save, normalizeMed, normalizeEmail, defaultSettings };
  })();

  /* ==========================================================
     5. MÓDULO Metrics
     Cálculos de stock, reclamos y próxima toma.
     ========================================================== */
  const Metrics = (function () {
    /**
     * Calcula el estado de existencias de un medicamento.
     * @param {object} medicamento Medicamento normalizado.
     * @param {number} threshold Porcentaje consumido que dispara la alerta.
     */
    const stock = (med, threshold) => {
      const initial = Math.max(0, Util.round(med.initial));
      const remaining = Math.min(initial, Math.max(0, Util.round(med.remaining)));
      const consumed = Math.max(0, initial - remaining);

      // Sin cantidad de referencia no se calcula porcentaje: se reporta 100 % disponible.
      const consumedPct = initial > 0 ? Math.round((consumed / initial) * 100) : 0;
      const remainingPct = initial > 0 ? Math.max(0, Math.round((remaining / initial) * 100)) : 100;

      return {
        initial,
        remaining,
        consumed,
        consumedPct,
        remainingPct,

        // Alerta principal: se consumió el umbral o más.
        alert: initial > 0 && consumedPct >= threshold,

        // Estado extremo: no queda nada.
        empty: initial > 0 && remaining <= 0
      };
    };

    /**
     * Calcula la próxima fecha de reclamo.
     * Algoritmo:
     *   1. Sin fecha configurada → null.
     *   2. Se cuentan los días desde la fecha inicial.
     *   3. Se avanza por intervalos completos hasta hoy o después.
     *   4. Si aún cae antes de hoy, se suma un intervalo extra.
     */
    const nextClaim = (med, today) => {
      if (!med.claimDate) return null;
      const start = Util.parseDate(med.claimDate);
      if (!start) return null;

      // Normalizamos "hoy" a medianoche para comparar solo fechas.
      const current = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const every = Math.max(1, Math.round(Number(med.claimEvery) || 30));
      const diff = Util.dayNumber(current) - Util.dayNumber(start);
      const steps = diff > 0 ? Math.ceil(diff / every) : 0;

      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + steps * every);

      if (Util.dayNumber(date) < Util.dayNumber(current)) {
        date.setDate(date.getDate() + every);
      }

      return { date, days: Util.dayNumber(date) - Util.dayNumber(current), every };
    };

    /**
     * Calcula la próxima toma de un medicamento a partir de sus horarios.
     * Se trabaja en minutos desde medianoche para evitar líos con segundos.
     */
    const nextDose = (horarios, now) => {
      const times = String(horarios || "")
        .split(",")
        .map((time) => time.trim())
        .filter((time) => TIME_PATTERN.test(time));

      if (!times.length) return null;

      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      let best = null;

      times.forEach((time) => {
        const parts = time.split(":").map(Number);
        const hourMinutes = parts[0] * 60 + parts[1];

        // Si la hora ya pasó, se programa para mañana; si es la actual, es "Ahora".
        const dayOffset = hourMinutes >= nowMinutes ? 0 : 1;
        const minutes = hourMinutes - nowMinutes + dayOffset * 1440;

        if (!best || minutes < best.minutes) {
          best = {
            time,
            minutes,
            date: new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset,
              parts[0], parts[1], 0, 0)
          };
        }
      });

      return best;
    };

    /**
     * Construye el resumen que consume la interfaz.
     * Aquí se concentran todos los cálculos del panel.
     */
    const summary = (state, today) => {
      // Se conserva la referencia original para saber la prioridad real con indexOf().
      const items = state.meds.map((med) => ({
        med,
        stock: stock(med, state.settings.threshold),
        claim: nextClaim(med, today)
      }));

      const totalInitial = Util.round(items.reduce((sum, item) => sum + item.stock.initial, 0));
      const totalRemaining = Util.round(items.reduce((sum, item) => sum + item.stock.remaining, 0));

      // Con cero medicamentos se muestra 100 % para no simular falta de stock.
      const globalPct = totalInitial > 0 ? Math.round((totalRemaining / totalInitial) * 100) : 100;

      // Próximas tomas ordenadas por cercanía; alimentan el reloj y el panel.
      const nextDoses = items
        .map((item) => ({ med: item.med, dose: nextDose(item.med.horarios, today) }))
        .filter((entry) => entry.dose)
        .sort((first, second) => first.dose.minutes - second.dose.minutes);

      return {
        items,
        alerts: items.filter((item) => item.stock.alert || item.stock.empty),
        claims: items.filter((item) => item.claim),
        soonClaims: items.filter((item) => item.claim && item.claim.days <= 7),
        nextDoses,
        fastingCount: state.meds.filter((med) => med.ayunas).length,
        totalInitial,
        totalRemaining,
        globalPct
      };
    };

    /**
     * Firma estable de los avisos actuales.
     * Evita abrir el correo automático dos veces con el mismo aviso.
     */
    const signature = (summaryData) => JSON.stringify({
      alerts: summaryData.alerts.map((item) => item.med.id).sort(),
      claims: summaryData.soonClaims.map((item) => item.med.id).sort()
    });

    return { stock, nextClaim, nextDose, summary, signature };
  })();

  /* ==========================================================
     6. MÓDULO Mailer
     Prepara el correo; no envía por red, abre el cliente del usuario.
     ========================================================== */
  const Mailer = (function () {
    /**
     * Construye el cuerpo del correo a partir del resumen.
     * Se arma un array de líneas y se une al final con saltos reales.
     */
    const body = (state, summaryData, today) => {
      // El destinatario se muestra también en el cuerpo para que quede claro
      // a qué correo se dirigía el aviso al generarse.
      const destination = state.settings.emailTo || EMAIL_TO;
      const lines = [
        "Hola,",
        "",
        "Aviso de LabControl · " + Util.formatLongDate(today),
        "Para: " + destination,
        ""
      ];

      // Bloque 1: medicamentos que superan el umbral de consumo.
      if (summaryData.alerts.length) {
        lines.push("⚠️ ALERTAS DE CANTIDAD (umbral: " + state.settings.threshold + "% consumido)");
        summaryData.alerts.forEach((item) => {
          lines.push(
            "• " + item.med.nombre + ": quedan " +
            Util.formatNumber(item.stock.remaining, 2) + " de " +
            Util.formatNumber(item.stock.initial, 2) + " " + item.med.unit +
            " (" + item.stock.consumedPct + "% consumido)." +
            (item.stock.empty ? " SIN STOCK." : "")
          );
        });
        lines.push("");
      }

      // Bloque 2: reclamos dentro de los próximos 7 días.
      if (summaryData.soonClaims.length) {
        lines.push("📅 RECLAMOS PRÓXIMOS (7 días)");
        summaryData.soonClaims.forEach((item) => {
          lines.push(
            "• " + item.med.nombre + ": " + Util.formatShortDate(item.claim.date) +
            " (en " + item.claim.days + " " + Util.plural(item.claim.days, "día", "días") +
            "), cada " + item.claim.every + " días."
          );
        });
        lines.push("");
      }

      // Bloque 3: próximas tomas, útil para el reloj incluido en el aviso.
      if (summaryData.nextDoses.length) {
        lines.push("⏰ PRÓXIMAS TOMAS");
        summaryData.nextDoses.slice(0, 5).forEach((entry) => {
          lines.push("• " + entry.med.nombre + ": " + entry.dose.time + ".");
        });
        lines.push("");
      }

      // Si no hay nada que avisar, se deja constancia explícita.
      if (!summaryData.alerts.length && !summaryData.soonClaims.length && !summaryData.nextDoses.length) {
        lines.push("No hay avisos pendientes en este momento.");
        lines.push("");
      }

      lines.push("Medicamentos registrados: " + state.meds.length + ".");
      lines.push("Panel: inventario global " + summaryData.globalPct + "% disponible.");
      lines.push("");
      lines.push("Generado por LabControl. Información guardada solo en este navegador.");

      return lines.join("\n");
    };

    /**
     * Codifica asunto y cuerpo en una URL mailto.
     * El destinatario se toma del ajuste guardado; si falla, vuelve al original.
     */
    const url = (text, today, emailTo) => {
      const subject = "Aviso de medicamentos · " + Util.toISO(today);
      const destination = emailTo || EMAIL_TO;
      return "mailto:" + destination +
        "?subject=" + encodeURIComponent(subject) +
        "&body=" + encodeURIComponent(text);
    };

    return { body, url };
  })();

  /* ==========================================================
     7. MÓDULO UI
     Solo pinta; no guarda ni modifica el estado.
     ========================================================== */
  const UI = (function () {
    /**
     * Aplica el tema al documento y actualiza el botón que lo controla.
     * aria-pressed comunica el estado a tecnologías de asistencia.
     */
    const applyTheme = (theme, elements) => {
      const isNight = theme === "night";
      document.documentElement.dataset.theme = isNight ? "night" : "day";
      elements.themeIcon.textContent = isNight ? "☀️" : "🌙";
      elements.themeLabel.textContent = isNight ? "Modo día" : "Modo noche";
      elements.themeToggle.setAttribute("aria-pressed", String(isNight));
    };

    /** Traduce minutos de espera a texto legible para el reloj. */
    const formatWait = (minutes) => {
      if (minutes <= 0) return "Ahora";
      if (minutes < 60) return "En " + minutes + " " + Util.plural(minutes, "minuto", "minutos");
      const hours = Math.floor(minutes / 60);
      const rest = minutes % 60;
      return "En " + hours + " h" + (rest ? " " + rest + " min" : "");
    };

    /**
     * Pinta el reloj en vivo.
     * Se llama cada segundo desde App, sin pasar por el render completo.
     */
    const renderClock = (elements, state, now) => {
      elements.clockTime.textContent = new Intl.DateTimeFormat("es-ES", {
        hour: "2-digit", minute: "2-digit", second: "2-digit"
      }).format(now);
      elements.clockDate.textContent = Util.formatLongDate(now);

      const doses = state.meds
        .map((med) => ({ med, dose: Metrics.nextDose(med.horarios, now) }))
        .filter((entry) => entry.dose)
        .sort((first, second) => first.dose.minutes - second.dose.minutes);

      if (!doses.length) {
        elements.clockList.innerHTML =
          '<div class="clock-empty">Agrega horarios a tus medicamentos para ver aquí la próxima toma.</div>';
        return;
      }

      elements.clockList.innerHTML = doses.map((entry) => {
        const soon = entry.dose.minutes <= 60;
        return '<article class="clock-item' + (soon ? " is-soon" : "") + '">' +
          '<span class="clock-icon" aria-hidden="true">⏰</span>' +
          '<div class="clock-body">' +
            "<strong>" + Util.escapeHtml(entry.med.nombre) + "</strong>" +
            "<span>" + Util.escapeHtml(entry.dose.time) + " · " +
              Util.escapeHtml(Util.formatShortDate(entry.dose.date)) + "</span>" +
          "</div>" +
          '<span class="clock-wait">' + Util.escapeHtml(formatWait(entry.dose.minutes)) + "</span>" +
        "</article>";
      }).join("");
    };

    /** Pinta el panel superior: tarjetas, inventario global y banner de alertas. */
    const renderSummary = (elements, state, summaryData, today) => {
      elements.todayLabel.textContent = Util.formatLongDate(today);

      // Helper local: HTML de una tarjeta de estadística.
      const stat = (label, value, detail, isAlert) =>
        '<article class="stat">' +
          '<span class="stat-label">' + Util.escapeHtml(label) + "</span>" +
          '<strong class="stat-value' + (isAlert ? " is-alert" : "") + '">' + Util.escapeHtml(value) + "</strong>" +
          '<span class="stat-detail">' + Util.escapeHtml(detail) + "</span>" +
        "</article>";

      const nextEntry = summaryData.nextDoses[0];

      elements.stats.innerHTML = [
        stat("Medicamentos", String(state.meds.length),
          summaryData.fastingCount + " en ayunas", false),

        stat("Alertas de cantidad", String(summaryData.alerts.length),
          "Umbral " + state.settings.threshold + "% consumido", summaryData.alerts.length > 0),

        stat("Próxima toma", nextEntry ? nextEntry.dose.time : "—",
          nextEntry ? "de " + nextEntry.med.nombre.slice(0, 18) : "Sin horarios", false),

        stat("Reclamos próximos", String(summaryData.soonClaims.length),
          "En los próximos 7 días", summaryData.soonClaims.length > 0),

        stat("Inventario global", summaryData.globalPct + "%",
          Util.formatNumber(summaryData.totalRemaining, 2) + " / " +
          Util.formatNumber(summaryData.totalInitial, 2) + " unidades",
          state.meds.length > 0 && summaryData.globalPct <= 20)
      ].join("");

      // Texto y barra del inventario global.
      elements.globalStockText.textContent =
        Util.formatNumber(summaryData.totalRemaining, 2) + " / " +
        Util.formatNumber(summaryData.totalInitial, 2) + " unidades";

      // La CSS lee esta variable para definir el ancho de la barra.
      elements.globalProgressFill.style.setProperty("--pct", summaryData.globalPct + "%");
      elements.globalProgressBar.setAttribute("aria-valuenow", String(summaryData.globalPct));

      elements.globalProgressBar.classList.toggle(
        "is-alert", state.meds.length > 0 && summaryData.globalPct <= 20
      );

      elements.globalStockHint.textContent = state.meds.length
        ? "Alerta individual cuando se consuma el " + state.settings.threshold + "% o más de un medicamento."
        : "Agrega medicamentos para comenzar el seguimiento.";

      // Banner de alertas: se oculta cuando no hay avisos.
      if (summaryData.alerts.length) {
        const names = summaryData.alerts.map((item) => Util.escapeHtml(item.med.nombre)).join(", ");
        elements.alertBanner.hidden = false;
        elements.alertBanner.innerHTML =
          "<strong>⚠️ " + summaryData.alerts.length + " " +
          Util.plural(summaryData.alerts.length, "medicamento con alerta", "medicamentos con alerta") + "</strong>" +
          "Revisa el stock o registra una reposición: " + names + ".";
      } else {
        elements.alertBanner.hidden = true;
        elements.alertBanner.innerHTML = "";
      }
    };

    /** Sincroniza el panel de correo: destinatario, umbral, checkbox, texto y mailto. */
    const renderEmail = (elements, state, summaryData, today) => {
      // El destinatario configurado se refleja en el campo, en la etiqueta y en el enlace.
      const destination = state.settings.emailTo || EMAIL_TO;
      elements.emailToInput.value = destination;
      elements.emailToBadge.textContent = destination;

      elements.thresholdInput.value = String(state.settings.threshold);
      elements.autoEmail.checked = Boolean(state.settings.autoEmail);

      const text = Mailer.body(state, summaryData, today);
      elements.mailPreview.textContent = text;
      elements.mailLink.href = Mailer.url(text, today, destination);
    };

    /** Helper: una entrada de la lista de definiciones de cada tarjeta. */
    const infoItem = (label, value) =>
      '<div class="info-item"><dt>' + Util.escapeHtml(label) + "</dt><dd>" +
      (value ? Util.escapeHtml(value) : "Sin registrar") + "</dd></div>";

    /**
     * Construye una tarjeta completa de medicamento.
     * @param {number} position Prioridad real dentro de state.meds (base 0).
     * @param {number} total Total de medicamentos para deshabilitar flechas.
     */
    const medCard = (item, position, total, threshold) => {
      const med = item.med;
      const stock = item.stock;
      const claim = item.claim;
      const next = Metrics.nextDose(med.horarios, new Date());

      // Etiquetas superiores: se descartan las vacías antes de unirlas.
      const tags = [
        med.ayunas ? '<span class="tag tag-red">En ayunas</span>' : "",
        '<span class="tag">Vía ' + Util.escapeHtml(med.via) + "</span>",
        next ? '<span class="tag tag-clock">⏰ ' + Util.escapeHtml(next.time) + "</span>" : "",
        stock.alert
          ? '<span class="tag tag-red">⚠ ' + stock.consumedPct + "% consumido</span>"
          : '<span class="tag tag-ok">Stock correcto</span>',
        claim
          ? '<span class="tag ' + (claim.days <= 7 ? "tag-red" : "") + '">Reclamo ' +
            Util.escapeHtml(Util.formatShortDate(claim.date)) + "</span>"
          : ""
      ].filter(Boolean).join("");

      return '<article class="med-card' + (stock.alert ? " is-alert" : "") + '">' +
        '<div class="med-card-head">' +
          '<div class="med-title-group">' +
            // Número de prioridad: 1 es el más importante.
            '<span class="priority" aria-label="Prioridad ' + (position + 1) + '">' + (position + 1) + "</span>" +
            "<div><h3>" + Util.escapeHtml(med.nombre) + '</h3><div class="med-tags">' + tags + "</div></div>" +
          "</div>" +
          '<span class="badge ' + (stock.alert ? "badge-alert" : "badge-soft") + '">' +
            (stock.empty ? "Sin stock" : stock.alert ? "Reponer pronto" : "Disponible") +
          "</span>" +
        "</div>" +

        // Información de toma, aplicación y preparación.
        '<dl class="med-info">' +
          infoItem("Horarios", med.horarios) +
          infoItem("Dosis por toma", Util.formatNumber(med.dose, 2) + " " + med.unit) +
          infoItem("Disolución / preparación", med.disolucion) +
          infoItem("Indicaciones", med.indicaciones) +
        "</dl>" +

        // Barra de inventario individual.
        '<div class="med-stock">' +
          '<div class="med-stock-head">' +
            "<span>Quedan <strong>" + Util.formatNumber(stock.remaining, 2) + " " +
              Util.escapeHtml(med.unit) + "</strong> de " + Util.formatNumber(stock.initial, 2) + "</span>" +
            "<span>" + stock.consumedPct + "% consumido · alerta al " + threshold + "%</span>" +
          "</div>" +
          '<div class="progress' + (stock.alert ? " is-alert" : "") + '" role="progressbar" ' +
            'aria-label="Cantidad restante de ' + Util.escapeHtml(med.nombre) + '" ' +
            'aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + stock.remainingPct + '">' +
            '<span style="--pct:' + stock.remainingPct + '%"></span>' +
          "</div>" +
        "</div>" +

        // Botones: todos llevan data-action y data-id para el listener delegado.
        '<div class="med-actions">' +
          '<button type="button" class="btn btn-ghost" data-action="dose" data-id="' + Util.escapeHtml(med.id) + '">✔ Toma</button>' +
          '<button type="button" class="btn btn-ghost" data-action="restock" data-id="' + Util.escapeHtml(med.id) + '">＋ Reponer</button>' +
          '<button type="button" class="btn btn-ghost" data-action="edit" data-id="' + Util.escapeHtml(med.id) + '">✎ Editar</button>' +
          '<span class="spacer"></span>' +
          '<button type="button" class="icon-btn" data-action="up" data-id="' + Util.escapeHtml(med.id) + '" ' +
            (position === 0 ? "disabled" : "") + ' aria-label="Subir prioridad de ' + Util.escapeHtml(med.nombre) + '">↑</button>' +
          '<button type="button" class="icon-btn" data-action="down" data-id="' + Util.escapeHtml(med.id) + '" ' +
            (position === total - 1 ? "disabled" : "") + ' aria-label="Bajar prioridad de ' + Util.escapeHtml(med.nombre) + '">↓</button>' +
          '<button type="button" class="icon-btn" data-action="delete" data-id="' + Util.escapeHtml(med.id) + '" ' +
            'aria-label="Eliminar ' + Util.escapeHtml(med.nombre) + '">🗑</button>' +
        "</div>" +
      "</article>";
    };

    /** Pinta la lista aplicando búsqueda y filtros; la prioridad mostrada es la real. */
    const renderMeds = (elements, state, summaryData, filters) => {
      const query = filters.search.trim().toLowerCase();

      const visible = summaryData.items.filter((item) => {
        const med = item.med;
        const text = [med.nombre, med.via, med.horarios, med.disolucion, med.indicaciones]
          .join(" ").toLowerCase();

        if (query && !text.includes(query)) return false;
        if (filters.filter === "fasting") return med.ayunas;
        if (filters.filter === "alert") return item.stock.alert || item.stock.empty;
        if (filters.filter === "claim") return item.claim && item.claim.days <= 7;
        return true;
      });

      elements.medCount.textContent = state.meds.length + " " +
        Util.plural(state.meds.length, "medicamento", "medicamentos");

      // Estado 1: todavía no hay medicamentos.
      if (!state.meds.length) {
        elements.medList.innerHTML =
          '<div class="empty-state"><h3>Todavía no hay medicamentos</h3>' +
          "<p>Agrega el primero para organizar horarios, vías, cantidades y reclamos.</p></div>";
        return;
      }

      // Estado 2: hay medicamentos, pero ninguno coincide con el filtro.
      if (!visible.length) {
        elements.medList.innerHTML =
          '<div class="empty-state"><h3>Sin resultados</h3><p>Prueba con otro filtro o búsqueda.</p></div>';
        return;
      }

      // Estado 3: tarjetas visibles.
      elements.medList.innerHTML = visible.map((item) =>
        medCard(item, state.meds.indexOf(item.med), state.meds.length, state.settings.threshold)
      ).join("");
    };

    /** Pinta la agenda de reclamos, ordenada por cercanía. */
    const renderClaims = (elements, summaryData) => {
      if (!summaryData.claims.length) {
        elements.claimList.innerHTML =
          '<div class="empty-state"><h3>Sin fechas de reclamo</h3>' +
          "<p>Define una fecha de reclamo con el calendario al crear o editar cada medicamento.</p></div>";
        return;
      }

      elements.claimList.innerHTML = summaryData.claims
        .slice() // Copia: no queremos reordenar el resumen original.
        .sort((first, second) => first.claim.days - second.claim.days)
        .map((item) => {
          const claim = item.claim;
          const day = new Intl.DateTimeFormat("es-ES", { day: "2-digit" }).format(claim.date);
          const month = new Intl.DateTimeFormat("es-ES", { month: "short" }).format(claim.date);

          return '<article class="claim-item' + (claim.days <= 7 ? " is-soon" : "") + '">' +
            '<div class="claim-date"><span class="claim-day">' + Util.escapeHtml(day) + "</span>" +
              '<span class="claim-month">' + Util.escapeHtml(month) + "</span></div>" +
            '<div class="claim-body"><strong>' + Util.escapeHtml(item.med.nombre) + "</strong>" +
              "<span>" + (claim.days === 0 ? "Es hoy" : "En " + claim.days + " " +
                Util.plural(claim.days, "día", "días")) + " · cada " + claim.every + " días</span></div>" +
          "</article>";
        }).join("");
    };

    /**
     * Abre el diálogo de medicamento en modo crear o editar.
     * Pasa null para crear; pasa un medicamento para editar.
     */
    const openMedDialog = (elements, med) => {
      const form = elements.medForm;
      form.reset();
      elements.formError.hidden = true;
      elements.formError.textContent = "";
      elements.dialogTitle.textContent = med ? "Editar medicamento" : "Nuevo medicamento";
      elements.medId.value = med ? med.id : "";

      // Se cargan los horarios del medicamento o se limpia la lista.
      Schedule.setFromString(med ? med.horarios : "");
      Schedule.sync(elements);
      elements.fTime.value = "";
      elements.timeHint.textContent = "Elige una hora y pulsa Agregar. Puedes registrar varias.";

      // El calendario se prepara, pero queda cerrado hasta que se pulse su botón.
      Calendar.prepare(elements, med ? med.claimDate : "");
      Calendar.close(elements);

      if (med) {
        // Solo se recorren las claves que existen como campos del formulario.
        const values = {
          nombre: med.nombre,
          initial: med.initial,
          remaining: med.remaining,
          unit: med.unit,
          dose: med.dose,
          claimEvery: med.claimEvery,
          disolucion: med.disolucion,
          indicaciones: med.indicaciones,
          via: med.via
        };

        Object.keys(values).forEach((key) => {
          const field = form.elements[key];
          if (field) field.value = values[key];
        });

        elements.fAyunas.checked = Boolean(med.ayunas);
      } else {
        // Valores iniciales cómodos para un medicamento nuevo.
        elements.fInitial.value = "30";
        elements.fRemaining.value = "30";
        elements.fDose.value = "1";
        elements.fClaimEvery.value = "30";
      }

      Util.openDialog(elements.medDialog);
      elements.fNombre.focus();
    };

    /** Abre el diálogo para registrar toma o reponer cantidad. */
    const openStockDialog = (elements, med) => {
      elements.stockTargetId = med.id;
      elements.stockTitle.textContent = "Ajustar " + med.nombre;
      elements.stockDescription.textContent =
        "Disponibles: " + Util.formatNumber(med.remaining, 2) + " " + med.unit +
        ". La reposición aumenta también la cantidad de referencia del lote.";

      // Por defecto se mueve una dosis habitual.
      elements.stockAmount.value = String(med.dose);
      Util.openDialog(elements.stockDialog);
      elements.stockAmount.focus();
      elements.stockAmount.select();
    };

    return {
      applyTheme,
      renderClock,
      renderSummary,
      renderEmail,
      renderMeds,
      renderClaims,
      openMedDialog,
      openStockDialog
    };
  })();

  /* ==========================================================
     8. MÓDULO App
     Controlador: conserva el estado, conecta eventos y coordina módulos.
     ========================================================== */
  const App = (function () {
    // Estado en memoria, cargado una sola vez al iniciar.
    let state = Storage.load();

    // Filtros temporales: no se guardan en localStorage.
    const filters = { search: "", filter: "all" };

    let toastTimer;

    /** Referencias al DOM, agrupadas para no repetir document.getElementById. */
    const elements = {
      // Cabecera.
      themeToggle: Util.byId("themeToggle"),
      themeIcon: Util.byId("themeIcon"),
      themeLabel: Util.byId("themeLabel"),
      addMedBtn: Util.byId("addMedBtn"),
      seedBtn: Util.byId("seedBtn"),

      // Panel de control.
      todayLabel: Util.byId("todayLabel"),
      stats: Util.byId("stats"),
      globalStockText: Util.byId("globalStockText"),
      globalProgressFill: Util.byId("globalProgressFill"),
      globalProgressBar: Util.byId("globalProgressBar"),
      globalStockHint: Util.byId("globalStockHint"),
      alertBanner: Util.byId("alertBanner"),

      // Reloj.
      clockTime: Util.byId("clockTime"),
      clockDate: Util.byId("clockDate"),
      clockList: Util.byId("clockList"),

      // Correo.
      emailToInput: Util.byId("emailToInput"),
      emailToBadge: Util.byId("emailToBadge"),
      thresholdInput: Util.byId("thresholdInput"),
      autoEmail: Util.byId("autoEmail"),
      mailLink: Util.byId("mailLink"),
      copyMailBtn: Util.byId("copyMailBtn"),
      mailPreview: Util.byId("mailPreview"),

      // Lista y filtros.
      searchInput: Util.byId("searchInput"),
      filterSelect: Util.byId("filterSelect"),
      medCount: Util.byId("medCount"),
      medList: Util.byId("medList"),
      claimList: Util.byId("claimList"),

      // Diálogo de medicamento.
      medDialog: Util.byId("medDialog"),
      medForm: Util.byId("medForm"),
      dialogTitle: Util.byId("dialogTitle"),
      medId: Util.byId("medId"),
      formError: Util.byId("formError"),
      fNombre: Util.byId("fNombre"),
      fInitial: Util.byId("fInitial"),
      fRemaining: Util.byId("fRemaining"),
      fDose: Util.byId("fDose"),
      fAyunas: Util.byId("fAyunas"),
      fTime: Util.byId("fTime"),
      addTimeBtn: Util.byId("addTimeBtn"),
      fHorarios: Util.byId("fHorarios"),
      fClaimDate: Util.byId("fClaimDate"),
      fClaimEvery: Util.byId("fClaimEvery"),
      timeChips: Util.byId("timeChips"),
      timeHint: Util.byId("timeHint"),
      calendarToggle: Util.byId("calendarToggle"),
      calendarWidget: Util.byId("calendarWidget"),
      calMonthLabel: Util.byId("calMonthLabel"),
      calPrev: Util.byId("calPrev"),
      calNext: Util.byId("calNext"),
      calendarGrid: Util.byId("calendarGrid"),
      calToday: Util.byId("calToday"),
      calClose: Util.byId("calClose"),

      // Diálogo de cantidad.
      stockDialog: Util.byId("stockDialog"),
      stockTitle: Util.byId("stockTitle"),
      stockDescription: Util.byId("stockDescription"),
      stockAmount: Util.byId("stockAmount"),
      doseBtn: Util.byId("doseBtn"),
      restockBtn: Util.byId("restockBtn"),

      // Mensajes.
      toast: Util.byId("toast"),
      stockTargetId: null
    };

    /** Muestra un mensaje breve y lo oculta automáticamente. */
    const showToast = (message) => {
      elements.toast.textContent = message;
      elements.toast.classList.add("is-visible");

      // clearTimeout evita que un mensaje anterior oculte uno más reciente.
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => elements.toast.classList.remove("is-visible"), 2800);
    };

    /** Muestra el error dentro del propio diálogo, junto al formulario. */
    const showFormError = (message) => {
      elements.formError.textContent = message;
      elements.formError.hidden = false;
    };

    /** Borra cualquier error previo del diálogo. */
    const clearFormError = () => {
      elements.formError.textContent = "";
      elements.formError.hidden = true;
    };

    /** Persiste el estado y avisa si localStorage no está disponible. */
    const persist = () => {
      if (!Storage.save(state)) showToast("No se pudo guardar en este navegador.");
    };

    /** Busca un medicamento por su identificador. */
    const findMed = (id) => state.meds.find((med) => med.id === id);

    /**
     * Limpia búsqueda y filtros.
     * Se llama después de crear/editar para que el medicamento never quede oculto
     * por un filtro anterior; era una causa habitual de "no me deja agregar".
     */
    const resetFilters = () => {
      filters.search = "";
      filters.filter = "all";
      elements.searchInput.value = "";
      elements.filterSelect.value = "all";
    };

    /** Aviso automático por correo, activado solo si el usuario lo habilitó. */
    const maybeAutoMail = (summaryData) => {
      if (!state.settings.autoEmail) return;
      if (!summaryData.alerts.length && !summaryData.soonClaims.length && !summaryData.nextDoses.length) return;

      const todayISO = Util.toISO(new Date());
      const currentSignature = Metrics.signature(summaryData);

      const alreadySent =
        state.settings.lastEmailDate === todayISO &&
        state.settings.lastAlertSignature === currentSignature;
      if (alreadySent) return;

      // Se marca como enviado antes de abrir el cliente para evitar repeticiones.
      state.settings.lastEmailDate = todayISO;
      state.settings.lastAlertSignature = currentSignature;
      persist();

      const now = new Date();
      const destination = state.settings.emailTo || EMAIL_TO;
      window.location.href = Mailer.url(Mailer.body(state, summaryData, now), now, destination);
      showToast("Abriendo el correo con los avisos…");
    };

    /** Render completo: cualquier cambio del usuario termina aquí. */
    const render = () => {
      // Un único "today" evita que un cruce de medianoche altere los cálculos.
      const today = new Date();
      const summaryData = Metrics.summary(state, today);

      UI.applyTheme(state.settings.theme, elements);
      UI.renderSummary(elements, state, summaryData, today);
      UI.renderClock(elements, state, today);
      UI.renderEmail(elements, state, summaryData, today);
      UI.renderMeds(elements, state, summaryData, filters);
      UI.renderClaims(elements, summaryData);

      maybeAutoMail(summaryData);
    };

    /**
     * Crea o actualiza un medicamento desde el formulario.
     * El campo oculto #medId distingue ambos modos.
     */
    const handleFormSubmit = (event) => {
      event.preventDefault();
      clearFormError();

      try {
        const data = new FormData(elements.medForm);
        const nombre = String(data.get("nombre") || "").trim();
        if (!nombre) {
          showFormError("Escribe el nombre del medicamento.");
          elements.fNombre.focus();
          return;
        }

        // Validación explícita de cantidades: antes un campo vacío se volvía 0 sin aviso.
        const rawInitial = String(data.get("initial") || "").trim();
        const rawRemaining = String(data.get("remaining") || "").trim();
        if (rawInitial === "" || rawRemaining === "") {
          showFormError("Indica la cantidad inicial y la cantidad restante.");
          return;
        }

        // FormData devuelve cadenas; se convierten y limitan a rangos válidos.
        const payload = {
          nombre,
          initial: Math.max(0, Util.round(rawInitial)),
          remaining: Math.max(0, Util.round(rawRemaining)),
          unit: String(data.get("unit") || "comprimidos"),
          dose: Math.max(0.1, Util.round(data.get("dose")) || 1),

          // Se usa el campo oculto sincronizado por Schedule, no el texto libre.
          horarios: elements.fHorarios.value.trim(),

          // Un checkbox solo aparece en FormData cuando está marcado.
          ayunas: data.get("ayunas") === "on",
          via: String(data.get("via") || "Oral"),
          disolucion: String(data.get("disolucion") || "").trim(),
          indicaciones: String(data.get("indicaciones") || "").trim(),
          claimDate: String(data.get("claimDate") || ""),
          claimEvery: Math.max(1, Math.round(Number(data.get("claimEvery")) || 30))
        };

        // Coherencia: no puede quedar más cantidad de la que existe.
        payload.remaining = Math.min(payload.initial, payload.remaining);

        const id = String(data.get("id") || "");

        if (id) {
          const index = state.meds.findIndex((med) => med.id === id);
          if (index >= 0) state.meds[index] = Storage.normalizeMed(Object.assign({ id }, payload));
          showToast("Medicamento actualizado.");
        } else {
          state.meds.push(Storage.normalizeMed(Object.assign({ id: Util.uid() }, payload)));
          showToast("Medicamento agregado.");
        }

        persist();
        resetFilters();
        Util.closeDialog(elements.medDialog);
        render();
      } catch (error) {
        // Si algo falla, se muestra en el diálogo en vez de fallar en silencio.
        console.error("Error al guardar el medicamento:", error);
        showFormError("No se pudo guardar. Revisa los datos e inténtalo de nuevo.");
      }
    };

    /**
     * Maneja todas las acciones de las tarjetas con un listener delegado.
     * closest() encuentra el botón aunque se haya clicado sobre su texto.
     */
    const handleMedAction = (event) => {
      const button = event.target.closest("button[data-action]");
      if (!button || button.disabled) return;

      const id = button.dataset.id;
      const med = findMed(id);
      if (!med) return;

      switch (button.dataset.action) {
        case "edit":
          UI.openMedDialog(elements, med);
          break;

        case "restock":
          UI.openStockDialog(elements, med);
          break;

        case "dose":
          // Descuenta la dosis habitual y nunca baja de cero.
          med.remaining = Math.max(0, Util.round(med.remaining - med.dose));
          persist();
          render();
          showToast("Toma registrada: " + Util.formatNumber(med.dose, 2) + " " + med.unit + " menos.");
          break;

        case "up":
        case "down": {
          const index = state.meds.indexOf(med);
          const target = button.dataset.action === "up" ? index - 1 : index + 1;
          if (target < 0 || target >= state.meds.length) return;

          // Intercambio de posiciones: esto define la prioridad.
          state.meds[index] = state.meds[target];
          state.meds[target] = med;

          persist();
          render();
          showToast("Prioridad actualizada.");
          break;
        }

        case "delete": {
          const confirmed = window.confirm("¿Eliminar " + med.nombre + " de la lista?");
          if (!confirmed) return;

          state.meds = state.meds.filter((item) => item.id !== id);
          persist();
          render();
          showToast("Medicamento eliminado.");
          break;
        }

        default:
          break;
      }
    };

    /**
     * Ejecuta el ajuste de cantidad del diálogo.
     * sign < 0 → registrar toma; sign > 0 → reponer.
     */
    const adjustStock = (sign) => {
      const amount = Util.round(elements.stockAmount.value);

      if (amount <= 0) {
        showToast("Indica una cantidad mayor que cero.");
        elements.stockAmount.focus();
        return;
      }

      const med = findMed(elements.stockTargetId);
      if (!med) return;

      if (sign < 0) {
        // Toma: solo baja la cantidad disponible.
        med.remaining = Math.max(0, Util.round(med.remaining - amount));
        showToast("Toma registrada.");
      } else {
        // Reposición: aumenta disponible Y referencia del lote.
        // El porcentaje consumido vuelve a calcularse sobre el lote nuevo.
        med.initial = Util.round(med.initial + amount);
        med.remaining = Util.round(med.remaining + amount);
        showToast("Reposición registrada.");
      }

      persist();
      Util.closeDialog(elements.stockDialog);
      render();
    };

    /**
     * Carga datos de ejemplo relativos a la fecha actual.
     * Incluye alerta, ayunas, vía alternativa, horarios y reclamos próximos.
     */
    const loadSeed = () => {
      if (state.meds.length && !window.confirm("¿Reemplazar la lista actual con datos de ejemplo?")) return;

      const today = new Date();
      const isoAfter = (days) => Util.toISO(new Date(
        today.getFullYear(), today.getMonth(), today.getDate() + days
      ));

      state.meds = [
        Storage.normalizeMed({
          id: Util.uid(),
          nombre: "Losartán 50 mg",
          initial: 30,
          remaining: 5,              // 83 % consumido → alerta inmediata.
          unit: "comprimidos",
          dose: 1,
          horarios: "09:00",
          via: "Oral",
          indicaciones: "Tomar con agua. Controlar la presión arterial.",
          claimDate: isoAfter(3),    // Reclamo dentro de 3 días.
          claimEvery: 30
        }),
        Storage.normalizeMed({
          id: Util.uid(),
          nombre: "Levotiroxina 50 mcg",
          initial: 30,
          remaining: 22,
          unit: "comprimidos",
          dose: 1,
          horarios: "07:00, 20:00",
          ayunas: true,              // Aparece en el filtro "En ayunas".
          via: "Oral",
          disolucion: "Tomar con un vaso de agua, 30–60 minutos antes del desayuno.",
          indicaciones: "No combinar con calcio o hierro en la misma toma.",
          claimDate: isoAfter(12),
          claimEvery: 30
        }),
        Storage.normalizeMed({
          id: Util.uid(),
          nombre: "Insulina glargina",
          initial: 100,
          remaining: 70,
          unit: "dosis",
          dose: 4,
          horarios: "22:00",
          via: "Subcutánea",         // Ejemplo de vía no oral.
          indicaciones: "Aplicar en abdomen o muslo, rotando los puntos de inyección.",
          claimDate: isoAfter(20),
          claimEvery: 30
        }),
        Storage.normalizeMed({
          id: Util.uid(),
          nombre: "Vitamina D3 1000 UI",
          initial: 60,
          remaining: 50,
          unit: "cápsulas",
          dose: 1,
          horarios: "13:00",
          via: "Oral",
          indicaciones: "Tomar con una comida que contenga grasa.",
          claimDate: isoAfter(45),
          claimEvery: 60
        })
      ];

      persist();
      resetFilters();
      render();
      showToast("Datos de ejemplo cargados.");
    };

    /** Conecta todos los eventos de la interfaz. */
    const bindEvents = () => {
      // Módulos con estado propio: calendario y horarios.
      Calendar.mount(elements);
      Schedule.mount(elements);

      // Tema claro / oscuro.
      elements.themeToggle.addEventListener("click", () => {
        state.settings.theme = state.settings.theme === "night" ? "day" : "night";
        persist();
        render();
      });

      // Apertura de diálogos y datos de ejemplo.
      elements.addMedBtn.addEventListener("click", () => UI.openMedDialog(elements, null));
      elements.seedBtn.addEventListener("click", loadSeed);

      // Formulario y lista de medicamentos.
      elements.medForm.addEventListener("submit", handleFormSubmit);
      elements.medList.addEventListener("click", handleMedAction);

      // Búsqueda y filtros: no se persisten, solo afectan al render actual.
      elements.searchInput.addEventListener("input", (event) => {
        filters.search = event.target.value;
        render();
      });

      elements.filterSelect.addEventListener("change", (event) => {
        filters.filter = event.target.value;
        render();
      });

      // Destinatario del correo: se valida al confirmar con Enter o al salir del campo.
      const commitEmail = () => {
        const email = Storage.normalizeEmail(elements.emailToInput.value);
        if (!email) {
          showToast("Correo no válido. Se conserva el destinatario anterior.");
          elements.emailToInput.value = state.settings.emailTo || EMAIL_TO;
          return;
        }
        state.settings.emailTo = email;
        elements.emailToInput.value = email;
        persist();
        render();
        showToast("Correo destinatario actualizado: " + email);
      };

      elements.emailToInput.addEventListener("change", commitEmail);

      elements.emailToInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          elements.emailToInput.blur(); // blur dispara change y guarda.
        }
      });

      // Umbral de alerta: normalizado entre 1 y 100.
      elements.thresholdInput.addEventListener("change", (event) => {
        const value = Math.min(100, Math.max(1, Math.round(Number(event.target.value) || 80)));
        state.settings.threshold = value;
        event.target.value = String(value);

        // Invalida la firma para que un cambio de umbral pueda generar aviso.
        state.settings.lastAlertSignature = "";

        persist();
        render();
        showToast("Umbral de alerta: " + value + "% consumido.");
      });

      // Correo automático opt-in.
      elements.autoEmail.addEventListener("change", (event) => {
        state.settings.autoEmail = event.target.checked;
        persist();
        render();
        showToast(state.settings.autoEmail ? "Aviso automático activado." : "Aviso automático desactivado.");
      });

      // Copia del texto del correo; clipboard puede fallar en file://.
      elements.copyMailBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(elements.mailPreview.textContent);
          showToast("Texto del correo copiado.");
        } catch (error) {
          showToast("No se pudo copiar. Abre el detalle y selecciona el texto.");
        }
      });

      // Botones del diálogo de cantidad.
      elements.doseBtn.addEventListener("click", () => adjustStock(-1));
      elements.restockBtn.addEventListener("click", () => adjustStock(1));

      // Cierre de diálogos mediante sus botones.
      document.querySelectorAll("[data-close-dialog]").forEach((button) => {
        button.addEventListener("click", () => {
          const dialog = Util.byId(button.dataset.closeDialog);
          if (!dialog) return;
          Util.closeDialog(dialog);
          if (dialog === elements.medDialog) Calendar.close(elements);
        });
      });

      // Cierre haciendo clic en el fondo del diálogo.
      [elements.medDialog, elements.stockDialog].forEach((dialog) => {
        dialog.addEventListener("click", (event) => {
          if (event.target !== dialog) return;
          Util.closeDialog(dialog);
          if (dialog === elements.medDialog) Calendar.close(elements);
        });
      });
    };

    /** Arranque: conecta eventos, pinta y arranca el reloj. */
    const init = () => {
      bindEvents();
      render();

      // El reloj se actualiza cada segundo sin repintar formularios ni correo.
      setInterval(() => UI.renderClock(elements, state, new Date()), 1000);
    };

    return { init };
  })();

  // Única llamada global: inicia toda la aplicación.
  App.init();
})();
