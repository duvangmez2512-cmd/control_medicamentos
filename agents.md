# agents.md

Instrucciones para agentes de IA que trabajen en este proyecto.

## Idioma

Toda la documentación, los comentarios y los mensajes de interfaz deben estar en **español**.

## Propósito del proyecto

**LabControl** es una aplicación estática para organizar medicamentos, horarios, cantidades y fechas de reclamación. Funciona completamente en el navegador y guarda la información en `localStorage`.

## Archivos del proyecto

| Archivo | Responsabilidad |
|---|---|
| `index.html` | Estructura semántica, paneles, diálogos, campos y comentarios explicativos. |
| `styles.css` | Diseño pastel azul/rojo estilo laboratorio, tema día/noche y responsive. |
| `script.js` | Estado, cálculos, render, eventos y persistencia. |
| `agents.md` | Este archivo de instrucciones. |

Si el usuario no pide lo contrario, **no agregues más archivos**。 En particular, no añadas frameworks, librerías, paquetes, fuentes externas ni recursos remotos.

## Restricciones obligatorias

- No usar frameworks.
- No usar APIs externas ni CDNs.
- No usar `var`; usar `const` y `let`.
- No usar código obsoleto como `document.write` ni `execCommand`.
- Mantener HTML semántico: `header`, `main`, `section`, `article`, `dialog`, `form`, `dl`, `footer`.
- Mantener comentarios explicativos paso a paso en los tres archivos.
- Toda la información se guarda en `localStorage` bajo la clave:

```text
labcontrol.medicamentos.v1
```

- Abrir `index.html` directamente debe funcionar con `file://`. Por eso `script.js` usa módulos IIFE, no `type="module"`.

## Arquitectura de `script.js`

Dentro de un IIFE principal hay estos módulos:

| Módulo | Función |
|---|---|
| `Util` | DOM, escape HTML, números, fechas, IDs y apertura/cierre segura de diálogos. |
| `Calendar` | Calendario mensual para elegir la fecha de reclamación. |
| `Schedule` | Selector de horarios con chips y campo oculto `fHorarios`. |
| `Storage` | Carga, normalización y guardado en `localStorage`. |
| `Metrics` | Stock, alerta del 80 %, próxima fecha de reclamo y próxima toma. |
| `Mailer` | Cuerpo del correo y URL `mailto:` con el destinatario configurado. |
| `UI` | Render de pantalla; no modifica el estado. |
| `App` | Controlador: estado, eventos, guardado y flujo de render. |

Reglas importante: **UI solo pinta; App decide; Storage persiste; Metrics calcula**.

## Estado persistido

Forma general:

```js
{
  version: 1,
  meds: [
    {
      id: "…",
      nombre: "…",
      initial: 30,
      remaining: 5,
      unit: "comprimidos",
      dose: 1,
      horarios: "07:00, 20:00",
      ayunas: false,
      via: "Oral",
      disolucion: "…",
      indicaciones: "…",
      claimDate: "2026-12-01",
      claimEvery: 30
    }
  ],
  settings: {
    theme: "day",
    emailTo: "duvangmez2512@gmail.com",
    threshold: 80,
    autoEmail: false,
    lastEmailDate: "",
    lastAlertSignature: ""
  }
}
```

Al cargar, normaliza siempre los datos: `remaining <= initial`, dosis mínima `0.1`, `claimEvery >= 1` y correo válido.

## Funcionalidades que no se deben romper

- Alta, edición y eliminación de medicamentos.
- Orden de prioridad con flechas ↑/↓.
- Registro de toma y reposición de stock.
- Barra de inventario individual y global.
- Alerta visual cuando se consume el umbral configurado, 80 % por defecto.
- Calendario de reclamación con fecha inicial y frecuencia en días.
- Reloj en vivo con la próxima toma de cada medicamento.
- Selector de horarios con varias horas por medicamento.
- Panel de correo con destinatario editable.
- Aviso automático opt-in, una vez por día por firma de avisos.
- Modo día/noche persistido.

## Correo

El destinatario se edita en `#emailToInput` y se guarda en `settings.emailTo`.

`Mailer.url()` debe construir:

```text
mailto:<settings.emailTo>?subject=…&body=…
```

Sin backend ni APIs externas no es posible enviar correos silenciosamente. La aplicación abre el cliente de correo del usuario con el destinatario, asunto y mensaje preparados. No intentes implementar envío real por red.

## Antes de terminar cualquier cambio

Ejecuta estas comprobaciones:

```bash
node --check script.js
```

Además verifica:

1. No hay declaraciones `var`.
2. No hay `http://` ni `https://` en los tres archivos.
3. Todo `Util.byId("…")` existe como `id="…"` en `index.html`.
4. Toda propiedad `elements.alguna` usada en `script.js` está declarada dentro del objeto `elements`.
5. Los módulos `Calendar`, `Schedule`, `Storage`, `Metrics`, `Mailer`, `UI` y `App` siguen existiendo.
6. El alta de medicamento abre el diálogo, guarda y cierra el diálogo correctamente.
7. El calendario genera 42 casillas y escribe en `#fClaimDate`.
8. Agregar una hora escribe `HH:MM` en `#fHorarios`.
9. Cambiar `#emailToInput` actualiza `#emailToBadge`, `#mailLink.href` y el cuerpo del correo.
10. El reloj muestra la hora actual y la próxima toma de cada medicamento.

## Estilo de edición

- Usa cambios puntuales con `edit` cuando sea posible.
- Si reescribes un archivo completo, conserva todos los comentarios y el comportamiento previo.
- Mantén los nombres de IDs y funciones existentes; otros archivos y el `localStorage` dependen de ellos.
- Agrega comentarios en español cuando introduzcas lógica nueva.
- No elimines el destinatario inicial `duvangmez2512@gmail.com`; es el valor por defecto, aunque el usuario pueda cambiarlo.
