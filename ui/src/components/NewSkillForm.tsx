import { useState } from "react";
import type { CompanySkillCreateRequest } from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { isO11KitUrl, looksLikeUrl } from "../lib/o11Kit";

const KIT_WORDS_RE = /\b(o11|kits?|gtm)\b/i;

export function NewSkillForm({
  onCreate,
  isPending,
  onCancel,
  onUseAsSource,
  onPickKits,
}: {
  onCreate: (payload: CompanySkillCreateRequest) => void;
  isPending: boolean;
  onCancel: () => void;
  onUseAsSource?: (url: string) => void;
  /** Switches to the o11 kits tab. */
  onPickKits?: () => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const isLink = looksLikeUrl(name);
  const mentionsKit = !isLink && KIT_WORDS_RE.test(name);

  function handleNameChange(value: string) {
    setName(value);
    if (isO11KitUrl(value) && onUseAsSource) onUseAsSource(value.trim());
  }

  return (
    <div className="border-b border-border px-4 py-4">
      <div className="space-y-3">
        <Input
          value={name}
          onChange={(event) => handleNameChange(event.target.value)}
          placeholder="Skill name"
          className="h-9 rounded-none border-0 border-b border-border px-0 shadow-none focus-visible:ring-0"
        />
        {isLink && (
          <p className="text-xs text-amber-600 dark:text-amber-400" role="alert">
            This looks like a link. Use the “From a link” tab to add it.
          </p>
        )}
        {mentionsKit && onPickKits && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-amber-600 dark:text-amber-400" role="note">
            This creates an empty skill, not an o11 kit.
            <Button type="button" variant="outline" size="xs" onClick={onPickKits}>
              Install an o11 kit instead
            </Button>
          </p>
        )}
        <Input
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
          placeholder="optional-shortname"
          className="h-9 rounded-none border-0 border-b border-border px-0 shadow-none focus-visible:ring-0"
        />
        <Textarea
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Short description"
          className="min-h-20 rounded-none border-0 border-b border-border px-0 shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={isPending}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => onCreate({ name, slug: slug || null, description: description || null })}
            disabled={isPending || name.trim().length === 0 || isLink}
          >
            {isPending ? "Creating..." : "Create skill"}
          </Button>
        </div>
      </div>
    </div>
  );
}
