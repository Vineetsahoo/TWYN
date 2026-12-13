export function PageHeader({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end gap-4">
      <div>
        <h1 className="text-2xl leading-tight font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 max-w-[70ch] text-fg-2">{description}</p>}
      </div>
      {actions && <div className="ml-auto flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function QueryError({ error }: { error: unknown }) {
  return (
    <div role="alert" className="rounded-lg border border-crit/35 bg-crit/8 px-4 py-3 text-[13.5px] text-crit">
      {error instanceof Error ? error.message : "Something went wrong loading this data."}
    </div>
  );
}
