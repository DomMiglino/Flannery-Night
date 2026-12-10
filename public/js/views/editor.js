// Strumenti di gestione delle partite, dentro la pagina Partite.
// Si apre sui sottopercorsi /partite/nuova e /partite/:id/modifica, solo
// per chi ha il permesso (la vista Partite non lo monta mai per gli altri).
// Pensato per il telefono: una colonna, bersagli da almeno 44 px, nessun
// scorrimento orizzontale.
//
// A differenza di prima, la pagina non si ridisegna tutta a ogni tocco:
// ogni squadra ha una ricerca fissa in alto e un elenco con la propria
// barra di scorrimento, ordinato per partite giocate. Aggiungere o togliere
// un giocatore cambia solo i pezzi interessati: la ricerca resta ferma e
// la pagina non torna in alto.
//
// Il risultato ufficiale lo calcola il server: qui si mostra solo
// un'anteprima non ufficiale prima del salvataggio.

import { ApiError, api } from "../api.js";
import { clear, el } from "../dom.js";
import { attesa, errore, nota, titolo } from "../ui.js";

function rigaStato(classe = "nota") {
  return el("p", { className: classe, attrs: { role: "status" } });
}

function normalizzaTesto(testo) {
  return String(testo || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

/** Chiave di ricerca già calcolata: nome senza maiuscole né accenti. */
export function chiaveDi(giocatore) {
  const g = giocatore || {};
  if (typeof g.chiave === "string") return g.chiave;
  return normalizzaTesto(g.name);
}

/** Confronto senza maiuscole né accenti per la ricerca per nome. Esclude già selezionati. */
export function filtraDisponibili(giocatori, selezionati, ricerca) {
  const liberi = (giocatori || []).filter((g) => !selezionati.has(g.id));
  const domanda = normalizzaTesto(ricerca);
  if (domanda === "") return liberi;
  return liberi.filter((g) => chiaveDi(g).includes(domanda));
}

/** Ordine dell'elenco candidati: prima chi ha giocate più partite, poi nome. */
export function ordinaPerPresenze(giocatori) {
  return [...(giocatori || [])].sort((a, b) => {
    const pa = Number(a.played) || 0;
    const pb = Number(b.played) || 0;
    if (pb !== pa) return pb - pa;
    const n = String(a.name).localeCompare(String(b.name), "it", { sensitivity: "base" });
    if (n !== 0) return n;
    return a.id < b.id ? -1 : 1;
  });
}

/** Giocatori che corrispondono alla ricerca (senza accenti né maiuscole). */
export function filtraPerNome(giocatori, ricerca) {
  const domanda = normalizzaTesto(ricerca);
  if (domanda === "") return [...(giocatori || [])];
  return (giocatori || []).filter((g) => chiaveDi(g).includes(domanda));
}

function infoPresenze(g) {
  const ruolo = g.role2 ? `${g.role}/${g.role2}` : g.role;
  const n = Number(g.played) || 0;
  return `${ruolo} · ${n} ${n === 1 ? "partita" : "partite"}`;
}

/** Anteprima locale non ufficiale: gol propri + autogol avversari. */
export function anteprimaPunteggio(squadraA, squadraB) {
  const somma = (lista, campo) => lista.reduce((t, r) => t + (Number(r[campo]) || 0), 0);
  const a = somma(squadraA, "goals") + somma(squadraB, "ownGoals");
  const b = somma(squadraB, "goals") + somma(squadraA, "ownGoals");
  return { a, b, testo: `A ${a} – ${b} B` };
}

function corpoPartita(stato) {
  return {
    date: stato.date,
    format: stato.format,
    teamA: stato.teamA.map((r) => ({ playerId: r.playerId, goals: r.goals, ownGoals: r.ownGoals, mvp: r.mvp })),
    teamB: stato.teamB.map((r) => ({ playerId: r.playerId, goals: r.goals, ownGoals: r.ownGoals, mvp: r.mvp })),
    guidinha: stato.guidinhaPlayer ? { playerId: stato.guidinhaPlayer, text: stato.guidinhaText } : null,
  };
}

/**
 * Editor di una partita. matchId null = nuova (stagione attiva), altrimenti
 * modifica. indietro = percorso dell'archivio. allaFine(messaggio) torna
 * all'archivio dopo salvataggio o eliminazione.
 */
export async function renderEditorPartita(root, ctx, { matchId, indietro, allaFine }) {
  clear(root);
  root.append(titolo(matchId ? "Modifica partita" : "Nuova partita"));
  root.append(attesa());

  let giocatori = [];
  /** Giocatori disponibili, con presenze nella stagione attiva e chiave di ricerca già calcolate. */
  let candidati = [];
  let perId = new Map();
  let stato = null;
  /** Riferimenti ai pezzi che cambiano senza ridisegnare la pagina. */
  const nodi = {};

  function chiaveDiSquadra(squadra) {
    return squadra === "teamA" ? "cercaA" : "cercaB";
  }

  function nomeDi(id) {
    const g = perId.get(id);
    return g ? g.name : id;
  }

  function squadre() {
    return [
      { squadra: "teamA", nome: "A" },
      { squadra: "teamB", nome: "B" },
    ];
  }

  /** Costruisce la pagina una sola volta; i pezzi si aggiornano da soli dopo. */
  function costruisci() {
    clear(root);
    root.append(titolo(matchId ? "Modifica partita" : "Nuova partita"));

    root.append(
      el("button", {
        className: "pulsante pulsante-secondario",
        text: "← Indietro",
        attrs: { type: "button" },
        on: { click: () => ctx.navigate(indietro) },
      }),
    );

    const corpo = el("div", { className: "editor-modulo" });

    const dataInput = el("input", {
      className: "testo",
      attrs: { type: "date", value: stato.date, "aria-label": "Data della partita" },
      on: { change: (evento) => (stato.date = evento.target.value) },
    });
    corpo.append(el("div", { className: "campo", children: [el("label", { className: "campo-etichetta", text: "Data" }), dataInput] }));

    const formatoSelect = el("select", {
      className: "selezione",
      attrs: { "aria-label": "Formato (giocatori per squadra)" },
      on: {
        change: (evento) => {
          stato.format = Number(evento.target.value);
          aggiornaContatori();
          aggiornaIscritti("teamA");
          aggiornaIscritti("teamB");
          aggiornaCandidati();
        },
      },
    });
    for (const n of [5, 6, 8]) {
      const op = el("option", { text: `${n} contro ${n}`, attrs: { value: String(n) } });
      if (stato.format === n) op.selected = true;
      formatoSelect.append(op);
    }
    corpo.append(el("div", { className: "campo", children: [el("label", { className: "campo-etichetta", text: "Formato" }), formatoSelect] }));
    root.append(corpo);

    for (const { squadra, nome } of squadre()) {
      root.append(bloccoSquadra(nome, squadra));
    }

    // Guidinha facoltativa: solo chi è in partita, con testo obbligatorio.
    const sceltaGuidinha = el("select", {
      className: "selezione",
      attrs: { "aria-label": "Giocatore della Guidinha" },
      on: {
        change: (evento) => {
          stato.guidinhaPlayer = evento.target.value;
          aggiornaGuidinha();
        },
      },
    });
    const testoGuidinha = el("textarea", {
      className: "testo editor-testo",
      attrs: { rows: "3", placeholder: "Testo della Guidinha", "aria-label": "Testo della Guidinha" },
      on: { input: (evento) => (stato.guidinhaText = evento.target.value) },
    });
    testoGuidinha.value = stato.guidinhaText || "";
    root.append(
      el("div", {
        className: "editor-squadra",
        children: [
          el("h3", { className: "editor-squadra-nome", text: "Guidinha (facoltativa)" }),
          el("div", { className: "campo", children: [el("label", { className: "campo-etichetta", text: "Giocatore" }), sceltaGuidinha] }),
          el("div", { className: "campo", children: [el("label", { className: "campo-etichetta", text: "Testo" }), testoGuidinha] }),
        ],
      }),
    );
    nodi.guidinha = sceltaGuidinha;

    nodi.anteprima = el("p", { className: "nota editor-anteprima" });
    root.append(nodi.anteprima);
    nodi.avviso = rigaStato();
    root.append(nodi.avviso);

    const salvaBtn = el("button", {
      className: "pulsante pulsante-grande",
      text: matchId ? "Salva le modifiche" : "Pubblica la partita",
      attrs: { type: "button" },
    });
    salvaBtn.addEventListener("click", () => chiediSalvataggio(salvaBtn));
    root.append(salvaBtn);

    if (matchId) {
      const elimina = el("button", {
        className: "pulsante pulsante-secondario pulsante-grande editor-elimina",
        text: "Elimina la partita",
        attrs: { type: "button" },
      });
      elimina.addEventListener("click", () => {
        clear(root);
        root.append(titolo("Modifica partita"));
        root.append(
          pannelloConferma(
            "Eliminare davvero? Non si può annullare: resta traccia solo nel registro.",
            "Sì, elimina",
            async () => {
              try {
                await api.eliminaPartita(matchId);
                allaFine("Partita eliminata.");
              } catch (erroreApi) {
                if (erroreApi instanceof ApiError && erroreApi.status === 401) {
                  ctx.sessioneScaduta();
                  return;
                }
                // Si torna all'editor dicendo perché non è stata eliminata.
                costruisci();
                if (nodi.avviso) {
                  nodi.avviso.className = "nota-errore";
                  nodi.avviso.textContent = erroreApi instanceof ApiError ? erroreApi.message : "Non riesco a eliminare la partita";
                }
              }
            },
            () => costruisci(),
          ),
        );
      });
      root.append(elimina);
    }

    // Stato iniziale dei pezzi (dati già caricati).
    aggiornaContatori();
    aggiornaIscritti("teamA");
    aggiornaIscritti("teamB");
    aggiornaCandidati();
    aggiornaGuidinha();
    aggiornaAnteprima();
  }

  function passoValore(contenitore, get, set, etichetta, onChange, max = 99) {
    const meno = el("button", {
      className: "editor-passo",
      text: "−",
      attrs: { type: "button", "aria-label": `Riduci ${etichetta}` },
      on: {
        click: () => {
          set(Math.max(0, get() - 1));
          numero.textContent = String(get());
          onChange();
        },
      },
    });
    const piu = el("button", {
      className: "editor-passo",
      text: "+",
      attrs: { type: "button", "aria-label": `Aumenta ${etichetta}` },
      on: {
        click: () => {
          set(Math.min(max, get() + 1));
          numero.textContent = String(get());
          onChange();
        },
      },
    });
    const numero = el("span", {
      className: "editor-numero",
      text: String(get()),
      attrs: { "aria-label": etichetta },
    });
    contenitore.append(meno);
    contenitore.append(numero);
    contenitore.append(piu);
  }

  function rigaGiocatore(squadra, indice, r) {
    const blocco = el("div", { className: "editor-giocatore" });
    blocco.append(el("span", { className: "editor-nome", text: nomeDi(r.playerId) }));
    const passi = el("div", { className: "editor-passi" });
    passi.append(el("span", { className: "editor-misura", text: "Gol" }));
    passoValore(
      passi,
      () => r.goals,
      (v) => {
        r.goals = v;
      },
      `Gol di ${nomeDi(r.playerId)}`,
      aggiornaAnteprima,
    );
    passi.append(el("span", { className: "editor-misura", text: "Autogol" }));
    passoValore(
      passi,
      () => r.ownGoals,
      (v) => {
        r.ownGoals = v;
      },
      `Autogol di ${nomeDi(r.playerId)}`,
      aggiornaAnteprima,
    );
    blocco.append(passi);
    const mvp = el("input", {
      attrs: { type: "checkbox", id: `mvp-${squadra}-${indice}` },
      on: {
        change: (evento) => {
          r.mvp = evento.target.checked;
          aggiornaAnteprima();
        },
      },
    });
    mvp.checked = r.mvp === true;
    blocco.append(
      el("label", { className: "editor-mvp", attrs: { for: `mvp-${squadra}-${indice}` }, children: [mvp, document.createTextNode(" MVP")] }),
    );
    const togli = el("button", {
      className: "pulsante pulsante-secondario editor-togli",
      text: "Togli",
      attrs: { type: "button", "aria-label": `Togli ${nomeDi(r.playerId)}` },
      on: {
        click: () => {
          stato[squadra].splice(indice, 1);
          if (stato.guidinhaPlayer === r.playerId) stato.guidinhaPlayer = "";
          aggiornaIscritti(squadra);
          aggiornaCandidati();
          aggiornaContatori();
          aggiornaGuidinha();
          aggiornaAnteprima();
        },
      },
    });
    blocco.append(togli);
    return blocco;
  }

  function aggiuntaGiocatore(squadra) {
    const chiave = chiaveDiSquadra(squadra);
    const cerca = el("input", {
      className: "testo",
      attrs: { type: "search", placeholder: "Cerca per nome", "aria-label": `Cerca giocatore da aggiungere in squadra ${squadra === "teamA" ? "A" : "B"}` },
      on: {
        input: (evento) => {
          stato[chiave] = evento.target.value;
          aggiornaCandidati(squadra);
        },
      },
    });
    cerca.value = stato[chiave] || "";
    const ricerca = el("div", { className: "editor-ricerca", children: [cerca] });

    const lista = el("div", { className: "editor-candidati", attrs: { "aria-label": `Giocatori per la squadra ${squadra === "teamA" ? "A" : "B"}` } });
    const bottoni = new Map();
    for (const g of candidati) {
      const info = el("span", { className: "editor-aggiungi-info", text: infoPresenze(g) });
      const bottone = el("button", {
        className: "editor-aggiungi",
        attrs: { type: "button", "aria-label": `Aggiungi ${g.name} alla squadra ${squadra === "teamA" ? "A" : "B"}` },
        on: {
          click: () => {
            aggiungi(squadra, g.id);
          },
        },
      });
      bottone.append(el("span", { className: "editor-aggiungi-nome", text: g.name }));
      bottone.append(info);
      lista.append(bottone);
      bottoni.set(g.id, { bottone, info });
    }
    const vuoto = nota("Nessun giocatore disponibile.");
    lista.append(vuoto);
    nodi[squadra] = { cerca, lista, bottoni, vuoto };
    return { ricerca, lista };
  }

  function bloccoSquadra(nome, squadra) {
    const attesi = stato.format;
    const blocco = el("section", {
      className: "editor-squadra",
      attrs: { "aria-label": `Squadra ${nome}` },
    });
    const intestazione = el("h3", { className: "editor-squadra-nome" });
    blocco.append(intestazione);

    // Contenitore scorrevole: ricerca fissa in cima, poi elenco candidati.
    const corpo = el("div", { className: "editor-squadra-corpo" });
    const { ricerca, lista } = aggiuntaGiocatore(squadra);
    corpo.append(ricerca, lista);
    blocco.append(corpo);

    // Giocatori già scelti: sezione separata sotto la ricerca.
    const iscritti = el("div", { className: "editor-iscritti" });
    stato[squadra].forEach((_, indice) => iscritti.append(rigaGiocatore(squadra, indice, stato[squadra][indice])));
    blocco.append(iscritti);

    nodi[squadra].intestazione = intestazione;
    nodi[squadra].iscritti = iscritti;
    return blocco;
  }

  function pannelloConferma(domanda, confermaTesto, onConferma, onAnnulla) {
    const stato = rigaStato();
    const conferma = el("button", {
      className: "pulsante pulsante-grande",
      text: confermaTesto,
      attrs: { type: "button" },
    });
    const annulla = el("button", {
      className: "pulsante pulsante-secondario pulsante-grande",
      text: "Annulla",
      attrs: { type: "button" },
      on: { click: onAnnulla },
    });
    // Durante la richiesta i tasti restano fermi: un secondo tocco non
    // manda una seconda richiesta, e si vede che il lavoro è in corso.
    conferma.addEventListener("click", async () => {
      if (conferma.disabled) return;
      conferma.disabled = true;
      annulla.disabled = true;
      stato.textContent = "Attendo…";
      try {
        await onConferma();
      } finally {
        conferma.disabled = false;
        annulla.disabled = false;
        stato.textContent = "";
      }
    });
    return el("div", {
      className: "blocco-errore",
      children: [
        el("p", { className: "nota-errore", text: domanda }),
        stato,
        el("div", { className: "pulsanti", children: [conferma, annulla] }),
      ],
    });
  }

  function chiediSalvataggio(salvaBtn) {
    if (matchId) {
      clear(root);
      root.append(titolo("Modifica partita"));
      root.append(
        pannelloConferma(
          "Salvare le modifiche? La partita resta pubblicata e la classifica si aggiorna.",
          "Sì, salva",
          async () => {
            await eseguiSalva(salvaBtn);
          },
          () => costruisci(),
        ),
      );
      return;
    }
    eseguiSalva(salvaBtn);
  }

  function aggiungi(squadra, id) {
    if (!perId.has(id)) return;
    const giaScelti = new Set([...stato.teamA, ...stato.teamB].map((r) => r.playerId));
    if (giaScelti.has(id)) return;
    stato[squadra].push({ playerId: id, goals: 0, ownGoals: 0, mvp: false });
    // Dopo la scelta la ricerca di quella squadra si svuota: l'elenco torna completo.
    const chiave = chiaveDiSquadra(squadra);
    if (stato[chiave]) {
      stato[chiave] = "";
      nodi[squadra].cerca.value = "";
    }
    aggiornaIscritti(squadra);
    aggiornaCandidati();
    aggiornaContatori();
    aggiornaGuidinha();
    aggiornaAnteprima();
  }

  function aggiornaIscritti(squadra) {
    const contenitore = nodi[squadra].iscritti;
    clear(contenitore);
    const attesi = stato.format;
    stato[squadra].forEach((r, indice) => {
      const riga = rigaGiocatore(squadra, indice, r);
      if (stato[squadra].length > attesi) riga.classList.add("editor-troppe");
      contenitore.append(riga);
    });
    nodi[squadra].intestazione.textContent = `Squadra ${squadra === "teamA" ? "A" : "B"} (${stato[squadra].length}/${attesi})`;
  }

  function aggiornaCandidati(solo = null) {
    const scelte = new Map();
    for (const r of stato.teamA) scelte.set(r.playerId, "A");
    for (const r of stato.teamB) scelte.set(r.playerId, "B");
    for (const { squadra } of squadre()) {
      if (solo && squadra !== solo) continue;
      const nodo = nodi[squadra];
      const testo = stato[chiaveDiSquadra(squadra)] || "";
      const domanda = normalizzaTesto(testo);
      const visibili = filtraPerNome(candidati, testo);
      const idVisibili = new Set(visibili.map((g) => g.id));
      for (const [id, { bottone, info }] of nodo.bottoni) {
        const sceltaIn = scelte.get(id);
        const scelto = sceltaIn !== undefined;
        // I giocatori già scelti escono dalla lista candidati e stanno solo nella sezione sotto.
        bottone.hidden = !idVisibili.has(id) || scelto;
        bottone.classList.toggle("editor-aggiungi-scelto", scelto);
        if (scelto) {
          info.textContent = `✓ Squadra ${sceltaIn}`;
          bottone.setAttribute("aria-label", `${nomeDi(id)}, già nella squadra ${sceltaIn}`);
        } else {
          info.textContent = infoPresenze(perId.get(id));
          bottone.setAttribute("aria-label", `Aggiungi ${nomeDi(id)} alla squadra ${squadra === "teamA" ? "A" : "B"}`);
        }
      }
      nodo.vuoto.hidden = visibili.length > 0;
      if (visibili.length === 0) {
        nodo.vuoto.textContent = domanda === "" ? "Nessun giocatore disponibile." : "Nessun nome corrisponde alla ricerca.";
      }
    }
  }

  function aggiornaContatori() {
    for (const { squadra } of squadre()) {
      const attesi = stato.format;
      const eccesso = stato[squadra].length > attesi;
      const nodo = nodi[squadra].iscritti;
      for (const figlio of nodo.children) {
        if (eccesso) figlio.classList.add("editor-troppe");
        else figlio.classList.remove("editor-troppe");
      }
    }
  }

  function aggiornaGuidinha() {
    const selezione = nodi.guidinha;
    if (!selezione) return;
    const inPartita = [...stato.teamA, ...stato.teamB].map((r) => r.playerId);
    if (stato.guidinhaPlayer && !inPartita.includes(stato.guidinhaPlayer)) stato.guidinhaPlayer = "";
    clear(selezione);
    selezione.append(el("option", { text: "Nessuna Guidinha", attrs: { value: "" } }));
    for (const id of inPartita) {
      const op = el("option", { text: nomeDi(id), attrs: { value: id } });
      if (stato.guidinhaPlayer === id) op.selected = true;
      selezione.append(op);
    }
    selezione.value = stato.guidinhaPlayer || "";
  }

  function aggiornaAnteprima() {
    if (!nodi.anteprima) return;
    const anteprima = anteprimaPunteggio(stato.teamA, stato.teamB);
    nodi.anteprima.textContent = `Anteprima: ${anteprima.testo}. Il risultato ufficiale lo calcola il server al salvataggio.`;
  }

  async function salva() {
    const corpoRichiesta = corpoPartita(stato);
    if (matchId) return api.salvaPartita(matchId, corpoRichiesta);
    return api.creaPartita(corpoRichiesta);
  }

  async function eseguiSalva(salvaBtn) {
    if (salvaBtn) salvaBtn.disabled = true;
    if (nodi.avviso) {
      nodi.avviso.className = "nota";
      nodi.avviso.textContent = "Salvataggio…";
    }
    try {
      const risposta = await salva();
      allaFine(`Salvata: ${risposta.result || ""}.`);
    } catch (erroreApi) {
      if (erroreApi instanceof ApiError && erroreApi.status === 401) {
        ctx.sessioneScaduta();
        return;
      }
      costruisci();
      if (nodi.avviso) {
        nodi.avviso.className = "nota-errore";
        nodi.avviso.textContent = erroreApi instanceof ApiError ? erroreApi.message : "Non riesco a salvare";
      }
    }
  }

  try {
    giocatori = (await api.giocatoriEditor()).players || [];
    if (matchId) {
      const dettaglio = await api.partitaGestione(matchId);
      // Stagione chiusa: niente editor, resta l'archivio in sola lettura.
      if (dettaglio.editable === false) {
        ctx.navigate(indietro);
        return;
      }
      stato = {
        id: dettaglio.id,
        date: dettaglio.date,
        format: dettaglio.format,
        teamA: dettaglio.teamA || [],
        teamB: dettaglio.teamB || [],
        guidinhaPlayer: dettaglio.guidinha ? dettaglio.guidinha.playerId : "",
        guidinhaText: dettaglio.guidinha ? dettaglio.guidinha.text : "",
        cercaA: "",
        cercaB: "",
      };
    } else {
      const oggi = new Date().toISOString().slice(0, 10);
      stato = { id: null, date: oggi, format: 5, teamA: [], teamB: [], guidinhaPlayer: "", guidinhaText: "", cercaA: "", cercaB: "" };
    }
    perId = new Map(giocatori.map((g) => [g.id, g]));
    candidati = ordinaPerPresenze(giocatori.map((g) => ({ ...g, chiave: chiaveDi(g) })));
    costruisci();
  } catch (erroreApi) {
    if (erroreApi instanceof ApiError && erroreApi.status === 401) {
      ctx.sessioneScaduta();
      return;
    }
    clear(root);
    root.append(titolo(matchId ? "Modifica partita" : "Nuova partita"));
    root.append(errore("Non riesco a caricare i dati", () => renderEditorPartita(root, ctx, { matchId, indietro, allaFine })));
  }
}
