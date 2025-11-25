import { useEffect, useState } from "react";
import "./App.css";

/**
 * Dynamic LP input UI using YALPS for solving in the browser.
 *
 * - Step 1: set numCrops, numSeasons
 * - Step 2: resource totals per season (land, water, labour, storage)
 * - Step 3: per-crop-per-season coefficients: water, labour, storage, profit
 * - Step 4: shows built LP and solver results (uses yalps.solve)
 */

type NamedVector = { [key: string]: number };
type Constraint = { namedVector: NamedVector; constraint: string; constant: number };

function makeVarName(cropIdx: number, seasonIdx: number) {
  return `x${cropIdx}${seasonIdx}`;
}

type Coeffs = { profit: number; water: number; labour: number; storage: number };

export default function App() {
  const [numCrops, setNumCrops] = useState<number>(3);
  const [numSeasons, setNumSeasons] = useState<number>(1);

  const [variables, setVariables] = useState<string[]>([]);

  const [coeffs, setCoeffs] = useState<{ [v: string]: Coeffs }>({});

  const [resourcesPerSeason, setResourcesPerSeason] = useState<
    { season: number; totalLand: number; totalWater: number; totalLabour: number; totalStorage: number }[]
  >([]);

  // "LP pieces" 
  const [objective, setObjective] = useState<NamedVector>({});
  const [constraints, setConstraints] = useState<Constraint[]>([]);

  // Solver result from yalps
  const [solution, setSolution] = useState<any | null>(null);

  const [step, setStep] = useState<number>(1);

  // regenerate variable names when numCrops/numSeasons changes
  useEffect(() => {
    const vars: string[] = [];
    for (let s = 1; s <= numSeasons; s++) {
      for (let i = 1; i <= numCrops; i++) {
        vars.push(makeVarName(i, s));
      }
    }
    setVariables(vars);

    // initialize coeffs for any new vars
    setCoeffs(prev => {
      const next = { ...prev };
      vars.forEach(v => {
        if (!next[v]) next[v] = { profit: 0, water: 0, labour: 0, storage: 0 };
      });
      Object.keys(next).forEach(k => {
        if (!vars.includes(k)) delete next[k];
      });
      return next;
    });

    // initialize resourcesPerSeason with defaults if needed
    setResourcesPerSeason(prev => {
      const next: typeof resourcesPerSeason = [];
      for (let s = 1; s <= numSeasons; s++) {
        const existing = prev.find(p => p.season === s);
        next.push(existing ?? { season: s, totalLand: 100, totalWater: 1000, totalLabour: 500, totalStorage: 50 });
      }
      return next;
    });
  }, [numCrops, numSeasons]);

  // Build and solve using yalps
  async function importAndSolveWithYalps(model: any) {
    try {
      const mod = await import("yalps");
      const { solve } = mod as any;
      const sol = solve(model);
      setSolution(sol);
      console.log("YALPS solution:", sol);
      return sol;
    } catch (err) {
      console.error("Failed to import/solve with yalps", err);
      setSolution({ error: String(err) });
      return null;
    }
  }

  // When user constructs final LP, build objective & constraints arrays
  async function buildLP() {
    const objForDisplay: NamedVector = {};
    variables.forEach(v => {
      objForDisplay[v] = coeffs[v]?.profit ?? 0;
    });

    // We'll create named constraints per season (land_s1, water_s1, labour_s1, storage_s1)
    const consForDisplay: Constraint[] = [];

    for (let s = 1; s <= numSeasons; s++) {
      const varsThisSeason = variables.filter(v => v.endsWith(String(s)));

      consForDisplay.push({
        namedVector: Object.fromEntries(varsThisSeason.map(v => [v, 1])),
        constraint: "<=",
        constant: resourcesPerSeason.find(r => r.season === s)?.totalLand ?? 0,
      });

      consForDisplay.push({
        namedVector: Object.fromEntries(varsThisSeason.map(v => [v, coeffs[v]?.water ?? 0])),
        constraint: "<=",
        constant: resourcesPerSeason.find(r => r.season === s)?.totalWater ?? 0,
      });

      consForDisplay.push({
        namedVector: Object.fromEntries(varsThisSeason.map(v => [v, coeffs[v]?.labour ?? 0])),
        constraint: "<=",
        constant: resourcesPerSeason.find(r => r.season === s)?.totalLabour ?? 0,
      });

      consForDisplay.push({
        namedVector: Object.fromEntries(varsThisSeason.map(v => [v, coeffs[v]?.storage ?? 0])),
        constraint: "<=",
        constant: resourcesPerSeason.find(r => r.season === s)?.totalStorage ?? 0,
      });
    }

    setObjective(objForDisplay);
    setConstraints(consForDisplay);

    // Build a YALPS model:
    // - direction: "maximize"
    // - objective: the objective name (we'll call it "profit")
    // - constraints: object keyed by constraintName -> { max: value }
    // - variables: object keyed by variableName -> { <constraintName>: coeff, profit: <profit> }
    const constraintsObj: { [k: string]: any } = {};
    const varsObj: { [k: string]: any } = {};

    for (let s = 1; s <= numSeasons; s++) {
      const landName = `land_s${s}`;
      const waterName = `water_s${s}`;
      const labourName = `labour_s${s}`;
      const storageName = `storage_s${s}`;

      const seasonRes = resourcesPerSeason.find(r => r.season === s)!;

      constraintsObj[landName] = { max: seasonRes?.totalLand ?? 0 };
      constraintsObj[waterName] = { max: seasonRes?.totalWater ?? 0 };
      constraintsObj[labourName] = { max: seasonRes?.totalLabour ?? 0 };
      constraintsObj[storageName] = { max: seasonRes?.totalStorage ?? 0 };

      const varsThisSeason = variables.filter(v => v.endsWith(String(s)));
      varsThisSeason.forEach(v => {
        if (!varsObj[v]) varsObj[v] = {};
        // Each variable contributes 1 to land
        varsObj[v][landName] = 1;
        // per-unit coefficients
        varsObj[v][waterName] = coeffs[v]?.water ?? 0;
        varsObj[v][labourName] = coeffs[v]?.labour ?? 0;
        varsObj[v][storageName] = coeffs[v]?.storage ?? 0;
        // profit is the objective coefficient (named "profit")
        varsObj[v]["profit"] = coeffs[v]?.profit ?? 0;
      });
    }

    const yalpsModel = {
      direction: "maximize" as const,
      objective: "profit",
      constraints: constraintsObj,
      variables: varsObj,
      integers: true
    };

    // Solve with YALPS and update UI with results
    await importAndSolveWithYalps(yalpsModel);

    setStep(4);
  }

  function updateCoeff(varName: string, field: keyof Coeffs, value: number) {
    setCoeffs(prev => ({ ...prev, [varName]: { ...(prev[varName] ?? { profit: 0, water: 0, labour: 0, storage: 0 }), [field]: value } }));
  }

  function updateResource(season: number, field: keyof (typeof resourcesPerSeason)[number], value: number) {
    setResourcesPerSeason(prev => prev.map(r => (r.season === season ? { ...r, [field]: value } : r)));
  }

  const canBuild = variables.length > 0 && variables.every(v => coeffs[v] !== undefined);

  return (
    <div className="App" style={{ padding: 20 }}>
      <h1>Crop Planning — dynamic LP builder</h1>

      {step === 1 && (
        <section>
          <h2>Step 1 — Dimensions</h2>
          <label>
            Number of Crops:
            <input type="number" min={1} value={numCrops} onChange={e => setNumCrops(Math.max(1, Number(e.target.value) || 1))} />
          </label>
          <br />
          <label>
            Number of Seasons:
            <input type="number" min={1} value={numSeasons} onChange={e => setNumSeasons(Math.max(1, Number(e.target.value) || 1))} />
          </label>
          <br />
          <button onClick={() => setStep(2)}>Next: Resource totals per season</button>
        </section>
      )}

      {step === 2 && (
        <section>
          <h2>Step 2 — Resource totals per season</h2>
          {resourcesPerSeason.map(r => (
            <div key={r.season} style={{ border: "1px solid #ddd", padding: 8, marginBottom: 8 }}>
              <h3>Season {r.season}</h3>
              <label>
                Total land (acres):
                <input type="number" value={r.totalLand} onChange={e => updateResource(r.season, "totalLand", Number(e.target.value) || 0)} />
              </label>
              <br />
              <label>
                Total water (litres):
                <input type="number" value={r.totalWater} onChange={e => updateResource(r.season, "totalWater", Number(e.target.value) || 0)} />
              </label>
              <br />
              <label>
                Total labour (hours):
                <input type="number" value={r.totalLabour} onChange={e => updateResource(r.season, "totalLabour", Number(e.target.value) || 0)} />
              </label>
              <br />
              <label>
                Total storage (tons):
                <input type="number" value={r.totalStorage} onChange={e => updateResource(r.season, "totalStorage", Number(e.target.value) || 0)} />
              </label>
            </div>
          ))}

          <button onClick={() => setStep(1)}>Back</button>{" "}
          <button onClick={() => setStep(3)}>Next: Enter crop parameters</button>
        </section>
      )}

      {step === 3 && (
        <section>
          <h2>Step 3 — Crop coefficients per variable</h2>
          <p>Enter profit/acre and resource usage per acre for every crop-season variable.</p>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 5fr", gap: 12 }}>
            <div style={{ fontWeight: "bold" }}>Variable</div>
            <div style={{ display: "flex", gap: 12 }}>
              <div style={{ width: 100 }}>Profit/acre</div>
              <div style={{ width: 120 }}>Water (L/acre)</div>
              <div style={{ width: 120 }}>Labour (hr/acre)</div>
              <div style={{ width: 120 }}>Storage (t/acre)</div>
            </div>
          </div>

          {variables.map(v => {
            const c = coeffs[v] ?? { profit: 0, water: 0, labour: 0, storage: 0 };
            return (
              <div key={v} style={{ display: "grid", gridTemplateColumns: "1fr 5fr", gap: 12, alignItems: "center", marginTop: 8 }}>
                <div style={{ fontWeight: 600 }}>{v}</div>
                <div style={{ display: "flex", gap: 12 }}>
                  <input style={{ width: 100 }} type="number" value={c.profit} onChange={e => updateCoeff(v, "profit", Number(e.target.value) || 0)} />
                  <input style={{ width: 120 }} type="number" value={c.water} onChange={e => updateCoeff(v, "water", Number(e.target.value) || 0)} />
                  <input style={{ width: 120 }} type="number" value={c.labour} onChange={e => updateCoeff(v, "labour", Number(e.target.value) || 0)} />
                  <input style={{ width: 120 }} type="number" value={c.storage} onChange={e => updateCoeff(v, "storage", Number(e.target.value) || 0)} />
                </div>
              </div>
            );
          })}

          <div style={{ marginTop: 16 }}>
            <button onClick={() => setStep(2)}>Back</button>{" "}
            <button onClick={() => { if (canBuild) buildLP(); else alert("Fill coefficients for all variables."); }}>Build LP & Solve</button>
          </div>
        </section>
      )}

      {step === 4 && (
        <section>
          <h2>Step 4 — Generated LP & Solver Output</h2>
          <p>Objective and constraints are built from your inputs.</p>

          <div style={{ display: "flex", gap: 20 }}>
            <div style={{ flex: 1 }}>
              <h3>Objective (per variable)</h3>
              <pre style={{ background: "#f7f7f7", color:"black", padding: 10, maxHeight: 300, overflow: "auto" }}>{JSON.stringify(objective, null, 2)}</pre>
            </div>
            <div style={{ flex: 2 }}>
              <h3>Constraints (display)</h3>
              <pre style={{ background: "#f7f7f7", color:"black", padding: 10, maxHeight: 300, overflow: "auto" }}>{JSON.stringify(constraints, null, 2)}</pre>
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <h3>Solver Result</h3>
            {solution ? (
              <div>
                <pre style={{ background: "#f1f1f1", color:"black", padding: 10 }}>{JSON.stringify(solution, null, 2)}</pre>

                {Array.isArray(solution?.variables) || solution?.variables ? (
                  <div style={{ marginTop: 12 }}>
                    <h4>Assigned variable values</h4>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead>
                        <tr>
                          <th style={{ border: "1px solid #ddd", padding: 6 }}>Variable</th>
                          <th style={{ border: "1px solid #ddd", padding: 6 }}>Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.isArray(solution.variables) ? (
                          solution.variables.map((entry: any, idx: number) => (
                            <tr key={idx}>
                              <td style={{ border: "1px solid #eee", padding: 6 }}>{entry[0]}</td>
                              <td style={{ border: "1px solid #eee", padding: 6 }}>{entry[1]}</td>
                            </tr>
                          ))
                        ) : (
                          Object.entries(solution.variables || {}).map(([k, v]: any) => (
                            <tr key={k}>
                              <td style={{ border: "1px solid #eee", padding: 6 }}>{k}</td>
                              <td style={{ border: "1px solid #eee", padding: 6 }}>{String(v)}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                    <div style={{ marginTop: 8 }}>
                      <strong>Status:</strong> {solution.status ?? "—"} &nbsp; <strong> Objective value:</strong> {solution.result ?? "—"}
                    </div>
                  </div>
                ) : (
                  <div>No variable assignments returned by solver (see raw output above).</div>
                )}
              </div>
            ) : (
              <div>Solver not run yet or returned no result.</div>
            )}
          </div>

          <div style={{ marginTop: 12 }}>
            <button onClick={() => setStep(3)}>Back</button>{" "}
            <button onClick={() => {
              // Re-run solver with the latest objective/constraints (rebuild)
              buildLP();
            }}>Re-run solver</button>
          </div>
        </section>
      )}

      <hr />
      <footer>
        <small>Tip: Give as accurate information as possible for best results.</small>
      </footer>
    </div>
  );
}
