"use client";
import { useMemo, useState } from "react";
import { api, useApi, PageHead, Btn, Card, Field, inputCls, SearchInput, Table, Badge, useToast } from "@/components/erp";

type City = { id: number; name: string; province: string | null; active: boolean; areaCount: number };
const PROVINCES = ["Punjab", "Sindh", "Khyber Pakhtunkhwa", "Balochistan", "Gilgit-Baltistan", "Azad Jammu & Kashmir", "Islamabad"];

export default function CitiesPage() {
  const { data, loading, reload } = useApi<{ cities: City[] }>("/api/cities");
  const cities = useMemo(() => data?.cities ?? [], [data]);
  const [q, setQ] = useState("");
  const [provinceFilter, setProvinceFilter] = useState("");
  const [name, setName] = useState("");
  const [province, setProvince] = useState("Punjab");
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editProvince, setEditProvince] = useState("Punjab");
  const { msg, setMsg, toast } = useToast();

  const filtered = useMemo(() => cities.filter((c) =>
    (!provinceFilter || c.province === provinceFilter) &&
    (!q || c.name.toLowerCase().includes(q.trim().toLowerCase()))), [cities, q, provinceFilter]);

  const total = cities.length;
  const activeCount = cities.filter((c) => c.active).length;
  const totalAreas = cities.reduce((a, c) => a + (c.areaCount || 0), 0);

  async function addCity() {
    if (!name.trim()) return setMsg("!City name is required");
    setSaving(true);
    try {
      await api("/api/cities", { method: "POST", body: JSON.stringify({ kind: "city", name: name.trim(), province }) });
      setName(""); reload(); setMsg("City added ✓");
    } catch (e) {
      setMsg("!" + (e instanceof Error ? e.message : "Failed to add city"));
    } finally { setSaving(false); }
  }

  async function saveEdit(c: City) {
    if (!editName.trim()) return setMsg("!City name is required");
    try {
      await api("/api/cities", { method: "PUT", body: JSON.stringify({ kind: "city", id: c.id, name: editName.trim(), province: editProvince, active: c.active }) });
      setEditId(null); reload(); setMsg("City updated ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to update city")); }
  }

  async function toggleActive(c: City) {
    try {
      await api("/api/cities", { method: "PUT", body: JSON.stringify({ kind: "city", id: c.id, name: c.name, province: c.province ?? undefined, active: !c.active }) });
      reload();
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to update city")); }
  }

  async function removeCity(c: City) {
    if (!window.confirm(`Delete city "${c.name}"? Its areas will also be removed.`)) return;
    try {
      await api("/api/cities", { method: "DELETE", body: JSON.stringify({ kind: "city", id: c.id }) });
      reload(); setMsg("City deleted ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to delete city")); }
  }

  return (
    <div>
      <PageHead title="🏙️ Cities" sub="Pakistan cities for party addresses & recovery schedules — preloaded, add/edit freely"
        actions={<><SearchInput value={q} onChange={setQ} placeholder="Search city…" /><Btn tone="ghost" onClick={() => window.print()}>🖨 Print list</Btn></>} />
      {toast}

      <div className="mb-4 grid gap-3 sm:grid-cols-3 print:hidden">
        <Card><div className="text-xs uppercase tracking-wide text-slate-500">Total cities</div><div className="mt-1 text-2xl font-bold text-slate-900">{total}</div></Card>
        <Card><div className="text-xs uppercase tracking-wide text-slate-500">Active</div><div className="mt-1 text-2xl font-bold text-emerald-700">{activeCount}</div></Card>
        <Card><div className="text-xs uppercase tracking-wide text-slate-500">Total areas</div><div className="mt-1 text-2xl font-bold text-slate-900">{totalAreas}</div></Card>
      </div>

      <Card>
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <Field label="New city name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Gujranwala" onKeyDown={(e) => { if (e.key === "Enter") void addCity(); }} /></Field>
          <Field label="Province">
            <select className={inputCls} value={province} onChange={(e) => setProvince(e.target.value)}>
              {PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Btn onClick={() => void addCity()} disabled={saving}>{saving ? "Adding…" : "+ Add city"}</Btn>
          <span className="text-slate-500 text-sm">|</span>
          <Field label="Province filter">
            <select className={inputCls} value={provinceFilter} onChange={(e) => setProvinceFilter(e.target.value)}>
              <option value="">All provinces</option>
              {PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <div className="pb-1 text-sm text-slate-500">{filtered.length} of {total} cities</div>
        </div>
      </Card>

      <div className="mt-4 print:hidden">
        {loading ? <div className="text-slate-500">Loading cities…</div> : (
          <Table head={["City", "Province", "Areas", "Status", ""]} empty="No cities found — add one above.">
            {filtered.map((c) => (
              <tr key={c.id} className="hover:bg-slate-50">
                <td className="px-3 py-2 font-medium">
                  {editId === c.id ? <input className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} /> : c.name}
                </td>
                <td className="px-3 py-2 text-slate-600">
                  {editId === c.id ? (
                    <select className={inputCls} value={editProvince} onChange={(e) => setEditProvince(e.target.value)}>
                      {PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  ) : (c.province ?? "—")}
                </td>
                <td className="px-3 py-2">{c.areaCount}</td>
                <td className="px-3 py-2">{c.active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge>}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  {editId === c.id ? (
                    <>
                      <button onClick={() => void saveEdit(c)} className="mr-2 text-xs font-semibold text-indigo-600 hover:underline">Save</button>
                      <button onClick={() => setEditId(null)} className="text-xs font-semibold text-slate-600 hover:underline">Cancel</button>
                    </>
                  ) : (
                    <>
                      <button onClick={() => { setEditId(c.id); setEditName(c.name); setEditProvince(c.province ?? "Punjab"); }} className="mr-2 text-xs font-semibold text-indigo-600 hover:underline">Edit</button>
                      <button onClick={() => void toggleActive(c)} className="mr-2 text-xs font-semibold text-slate-600 hover:underline">{c.active ? "Deactivate" : "Activate"}</button>
                      <button onClick={() => void removeCity(c)} className="text-xs font-semibold text-red-600 hover:underline">Delete</button>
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
        <h1 className="text-center text-xl font-bold">Cities List</h1>
        <p className="mb-4 text-center text-sm text-slate-600">{total} cities · {totalAreas} areas</p>
        <table className="w-full border-collapse text-sm">
          <thead><tr>
            <th className="border border-slate-400 px-2 py-1 text-left">#</th>
            <th className="border border-slate-400 px-2 py-1 text-left">City</th>
            <th className="border border-slate-400 px-2 py-1 text-left">Province</th>
            <th className="border border-slate-400 px-2 py-1 text-right">Areas</th>
            <th className="border border-slate-400 px-2 py-1 text-center">Status</th>
          </tr></thead>
          <tbody>
            {filtered.map((c, i) => (
              <tr key={c.id}>
                <td className="border border-slate-400 px-2 py-1">{i + 1}</td>
                <td className="border border-slate-400 px-2 py-1">{c.name}</td>
                <td className="border border-slate-400 px-2 py-1">{c.province ?? "—"}</td>
                <td className="border border-slate-400 px-2 py-1 text-right">{c.areaCount}</td>
                <td className="border border-slate-400 px-2 py-1 text-center">{c.active ? "Active" : "Inactive"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
