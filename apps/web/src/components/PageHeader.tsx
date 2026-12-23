export function PageHeader({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end gap-4">
      <div>
        <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.025em] max-sm:text-[24px]">{title}</h1>
        {description && <p className="mt-1.5 max-w-[72ch] text-[14.5px] text-fg-2">{description}</p>}
      </div>
      {actions && <div className="ml-auto flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function QueryError({ error }: { error: unknown }) {
  return (
    <div role="alert" className="mb-4 rounded-xl border border-crit/35 bg-crit/6 px-4 py-3 text-[13.5px] text-crit">
      {error instanceof Error ? error.message : "Something went wrong loading this data."}
    </div>
  );
}
