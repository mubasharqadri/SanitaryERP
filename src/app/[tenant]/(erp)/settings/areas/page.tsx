"use client";
import { useMemo, useState } from "react";
import { api, useApi, PageHead, Btn, Card, Field, inputCls, SearchInput, Table, Badge, useToast } from "@/components/erp";

type City = { id: number; name: string; province: string | null; active: boolean; areaCount: number };
type Area = { id: number; cityId: number; name: string; active: boolean };

export default function AreasPage() {
  const { data: cityData, loading: citiesLoading, reload: reloadCities } = useApi<{ cities: City[] }>("/api/cities");
  const cities = cityData?.cities ?? [];
  const [cityId, setCityId] = useState<number>(0);
  const effectiveCityId = cityId || (cities[0]?.id ?? 0);
  const { data: areaData, loading: areasLoading, reload: reloadAreas } = useApi<{ areas: Area[] }>(
    effectiveCityId ? `/api/cities?cityId=${effectiveCityId}` : null);
  const areas = useMemo(() => areaData?.areas ?? [], [areaData]);
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const { msg, setMsg, toast } = useToast();
  void msg;

  const selectedCity = cities.find((c) => c.id === effectiveCityId) ?? null;
  const filtered = useMemo(() => areas.filter((a) => !q || a.name.toLowerCase().includes(q.trim().toLowerCase())), [areas, q]);

  async function addArea() {
    if (!effectiveCityId) return setMsg("!Select a city first");
    if (!name.trim()) return setMsg("!Area name is required");
    setSaving(true);
    try {
      await api("/api/cities", { method: "POST", body: JSON.stringify({ kind: "area", cityId: effectiveCityId, name: name.trim() }) });
      setName(""); reloadAreas(); reloadCities(); setMsg("Area added ✓");
    } catch (e) {
      setMsg("!" + (e instanceof Error ? e.message : "Failed to add area"));
    } finally { setSaving(false); }
  }

  async function saveEdit(a: Area) {
    if (!editName.trim()) return setMsg("!Area name is required");
    try {
      await api("/api/cities", { method: "PUT", body: JSON.stringify({ kind: "area", id: a.id, name: editName.trim(), active: a.active }) });
      setEditId(null); reloadAreas(); setMsg("Area updated ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to update area")); }
  }

  async function toggleActive(a: Area) {
    try {
      await api("/api/cities", { method: "PUT", body: JSON.stringify({ kind: "area", id: a.id, name: a.name, active: !a.active }) });
      reloadAreas();
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to update area")); }
  }

  async function removeArea(a: Area) {
    if (!window.confirm(`Delete area "${a.name}"?`)) return;
    try {
      await api("/api/cities", { method: "DELETE", body: JSON.stringify({ kind: "area", id: a.id }) });
      reloadAreas(); reloadCities(); setMsg("Area deleted ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to delete area")); }
  }

  return (
    <div>
      <PageHead title="📍 Areas" sub="Localities within each city — party addresses & recovery schedules. Preloaded for major Pakistan cities."
        actions={<><SearchInput value={q} onChange={setQ} placeholder="Search areas…" /><Btn tone="ghost" onClick={() => window.print()}>🖨 Print list</Btn></>} />
      {toast}

      <Card>
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <Field label="City">
            <select className={inputCls} value={effectiveCityId} onChange={(e) => { setCityId(Number(e.target.value)); setQ(""); setEditId(null); }}>
              {cities.map((c) => <option key={c.id} value={c.id}>{c.name}{c.province ? ` — ${c.province}` : ""} ({c.areaCount})</option>)}
            </select>
          </Field>
          <Field label="New area name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Gulberg" onKeyDown={(e) => { if (e.key === "Enter") void addArea(); }} /></Field>
          <Btn onClick={() => void addArea()} disabled={saving}>{saving ? "Adding…" : "+ Add area"}</Btn>
          <div className="pb-1 text-sm text-slate-500">
            {selectedCity ? `${filtered.length} of ${areas.length} areas in ${selectedCity.name}` : ""}
          </div>
        </div>
      </Card>

      <div className="mt-4 print:hidden">
        {citiesLoading || areasLoading ? <div className="text-slate-500">Loading areas…</div> : (
          <Table head={["Area", "City", "Status", ""]} empty={selectedCity ? `No areas yet for ${selectedCity.name}. Add one above.` : "Select a city to see its areas."}>
            {filtered.map((a) => (
              <tr key={a.id} className="hover:bg-slate-50">
                <td className="px-3 py-2 font-medium">
                  {editId === a.id ? <input className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} /> : a.name}
                </td>
                <td className="px-3 py-2 text-slate-600">{selectedCity?.name ?? "—"}</td>
                <td className="px-3 py-2">{a.active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge>}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  {editId === a.id ? (
                    <>
                      <button onClick={() => void saveEdit(a)} className="mr-2 text-xs font-semibold text-indigo-600 hover:underline">Save</button>
                      <button onClick={() => setEditId(null)} className="text-xs font-semibold text-slate-600 hover:underline">Cancel</button>
                    </>
                  ) : (
                    <>
                      <button onClick={() => { setEditId(a.id); setEditName(a.name); }} className="mr-2 text-xs font-semibold text-indigo-600 hover:underline">Edit</button>
                      <button onClick={() => void toggleActive(a)} className="mr-2 text-xs font-semibold text-slate-600 hover:underline">{a.active ? "Deactivate" : "Activate"}</button>
                      <button onClick={() => void removeArea(a)} className="text-xs font-semibold text-red-600 hover:underline">Delete</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>

      {/* Printable list */}
      <div className="print-area hidden print:block">
        <h1 className="text-center text-xl font-bold">Areas — {selectedCity?.name ?? ""}</h1>
        <p className="mb-4 text-center text-sm text-slate-600">{selectedCity?.province ?? ""} · {filtered.length} areas</p>
        <table className="w-full border-collapse text-sm">
          <thead><tr>
            <th className="border border-slate-400 px-2 py-1 text-left">#</th>
            <th className="border border-slate-400 px-2 py-1 text-left">Area</th>
            <th className="border border-slate-400 px-2 py-1 text-center">Status</th>
          </tr></thead>
          <tbody>
            {filtered.map((a, i) => (
              <tr key={a.id}>
                <td className="border border-slate-400 px-2 py-1">{i + 1}</td>
                <td className="border border-slate-400 px-2 py-1">{a.name}</td>
                <td className="border border-slate-400 px-2 py-1 text-center">{a.active ? "Active" : "Inactive"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
