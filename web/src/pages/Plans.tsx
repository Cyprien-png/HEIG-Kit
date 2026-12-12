import { ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { useState } from "react";
import { Link } from "react-router-dom";
import { excerpt } from "../components/Markdown";
import { Badge, Empty, ErrorBox, Loading, PageHeader, Toggle } from "../components/ui";
import { useApi } from "../lib/api";
import { day, startOfDay, today } from "../lib/format";
import type { RevisionPlan } from "../lib/types";

/** Done in full colour, handed in half way there, the rest empty. */
export function PlanBar({ plan }: { plan: RevisionPlan }) {
  const { total, done, submitted } = plan.progress;
  const part = (n: number) => `${total ? (n / total) * 100 : 0}%`;
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`${done} activités faites sur ${total}${submitted ? `, ${submitted} en correction` : ""}`}>
      <div className="bg-ok" style={{ width: part(done) }} />
      <div className="bg-info" style={{ width: part(submitted) }} />
    </div>
  );
}

export const period = (p: Pick<RevisionPlan, "startsOn" | "endsOn">) => `${day(startOfDay(p.startsOn))} – ${day(startOfDay(p.endsOn))}`;

function PlanCard({ plan: p }: { plan: RevisionPlan }) {
  const now = today();
  const { total, done, submitted, late, todayTotal, todayDone } = p.progress;
  const when = p.archived ? "archivé" : now < p.startsOn ? "à venir" : now > p.endsOn ? "terminé" : todayTotal === 0 ? "rien aujourd'hui" : todayDone === todayTotal ? "journée finie" : `aujourd'hui : ${todayDone}/${todayTotal}`;
  return (
    <Link to={`/plans/${p.id}`} className="flex flex-col rounded-xl border border-line bg-surface p-4 shadow-card transition-colors hover:border-line-strong">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
        <span>{period(p)}</span>
        <Badge tone={!p.archived && now >= p.startsOn && now <= p.endsOn && todayTotal > 0 ? (todayDone === todayTotal ? "ok" : "accent") : "neutral"}>{when}</Badge>
      </div>
      <h2 className="mt-1.5 text-base font-semibold leading-snug">{p.title}</h2>
      {p.description && <p className="mt-1 line-clamp-3 text-sm text-ink-2">{excerpt(p.description, 220)}</p>}
      <div className="mt-auto pt-4">
        <PlanBar plan={p} />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-2">
          <span className="tabular-nums">{done}/{total} faites{submitted > 0 && `, ${submitted} en correction`}</span>
          {late > 0 && !p.archived && <span className="inline-flex items-center gap-1 text-warn"><ExclamationTriangleIcon className="h-4 w-4" /> {late} en retard</span>}
        </div>
      </div>
    </Link>
  );
}

/** The revision plans of the student, written by the agents. */
export function Plans() {
  const [archived, setArchived] = useState(false);
  const plans = useApi<{ plans: RevisionPlan[] }>(`/api/revision-plans${archived ? "?archived=true" : ""}`);
  const list = plans.data?.plans ?? [];
  return (
    <div className="space-y-4">
      <PageHeader title="Plannings" subtitle="Vos périodes de révision, jour par jour" actions={<Toggle checked={archived} onChange={setArchived} label="Archivés" />} />
      {plans.error && <ErrorBox error={plans.error} retry={plans.reload} />}
      {plans.loading && !plans.data ? (
        <Loading />
      ) : list.length === 0 ? (
        !plans.error && <Empty title="Aucun planning" hint="Demandez à l'agent « prépare-moi un planning de révision du 21 décembre au 10 janvier pour tous mes cours, je suis absent du 27 au 30 » : il prépare les cartes, les quiz et les feuilles, et les répartit jour par jour." />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {list.map((p) => <PlanCard key={p.id} plan={p} />)}
        </div>
      )}
    </div>
  );
}
