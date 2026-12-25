import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useLanguage } from "@/context/lang-context";

interface SearchFieldProps {
  value: string;
  placeholder: string;
  onSearch: (value: string) => void;
}

export function SearchField({ value, placeholder, onSearch }: SearchFieldProps) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  useEffect(() => {
    if (draft.trim() === value) return;
    const id = setTimeout(() => onSearch(draft.trim()), 300);
    return () => clearTimeout(id);
  }, [draft, value, onSearch]);

  return (
    <form role="search" className="relative min-w-[min(100%,16rem)] flex-1" onSubmit={e => { e.preventDefault(); onSearch(draft.trim()); }}>
      <Search className="field-icon" />
      <Input aria-label={t("common.search")} value={draft} maxLength={200} placeholder={placeholder}
        className="pr-9 pl-10 text-[13px]" onChange={e => setDraft(e.target.value)} />
      {draft && <button className="text-muted-foreground absolute inset-y-0 right-0 grid w-10 place-items-center" type="button"
        aria-label={t("common.reset")} onClick={() => { setDraft(""); onSearch(""); }}><X className="size-4" /></button>}
    </form>
  );
}
