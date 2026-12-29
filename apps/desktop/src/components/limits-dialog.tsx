"use client";

import type { LimitForm, Params, RequirementsFile, Result } from "@patina/app-protocol";
import { Button, Dialog, Tabs, tabPanel } from "@patina/ui";
import { useEffect, useState } from "react";

type Answer = { ok: true } | { ok: false; problem: string };
export type LimitsApi = {
  readLimits: () => Promise<Result<"limits.read">>;
  proposeLimits: (asked: Params<"limits.propose">) => Promise<Answer>;
  readFile: () => Promise<RequirementsFile>;
  proposeFile: (text: string, reason: string) => Promise<Answer>;
};

const FIELD = "rounded-md border border-seam bg-slag px-2 py-1 text-sm text-bone placeholder:text-ash";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const keyOf = (limit: LimitForm, at: number) => `${limit.index}-${at}`;

/** The numbers that differ from the file, or undefined while one of them isn't a number. */
export function editsOf(limits: LimitForm[], typed: Record<string, string>) {
  const edits: Params<"limits.propose">["edits"] = [];
  for (const limit of limits)
    for (const [at, { field, axis, value }] of limit.fields.entries()) {
      const text = typed[keyOf(limit, at)];
      if (text === undefined) continue;
      // Number("") is 0, which would turn an empty field into a limit.
      const number = text.trim() === "" ? Number.NaN : Number(text.trim().replace(",", "."));
      if (!Number.isFinite(number)) return undefined;
      if (number !== value)
        edits.push({ index: limit.index, field, value: number, ...(axis === undefined ? {} : { axis }) });
    }
  return edits;
}

/**
 * The person's own limits, as numbers or as the whole file. Either is sent as a proposal, which waits in the review as
 * an agent's does, so nothing here changes a requirement by itself.
 */
export function LimitsDialog({
  api,
  close,
  sent,
  ready = true,
}: {
  api: LimitsApi;
  close: () => void;
  sent: () => void;
  ready?: boolean;
}) {
  const [tab, setTab] = useState<"numbers" | "file">("numbers");
  const [form, setForm] = useState<{ limits: LimitForm[]; textHash: string }>();
  const [formProblem, setFormProblem] = useState<string>();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [file, setFile] = useState<RequirementsFile>();
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string>();
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let live = true;
    api.readLimits().then(
      (it) => {
        if (!live) return;
        if ("problem" in it) {
          setFormProblem(it.problem);
          setTab("file");
        } else setForm(it);
      },
      (error) => live && setFormProblem(messageOf(error)),
    );
    api.readFile().then(
      (it) => {
        if (!live) return;
        setFile(it);
        setText(it.text);
      },
      (error) => live && setProblem(messageOf(error)),
    );
    return () => {
      live = false;
    };
  }, [api]);

  const edits = form ? editsOf(form.limits, typed) : [];
  const changed = tab === "numbers" ? Boolean(edits?.length) : file !== undefined && text !== file.text;
  const send = async () => {
    setSending(true);
    setProblem(undefined);
    try {
      const answer =
        tab === "numbers" && form && edits
          ? await api.proposeLimits({ textHash: form.textHash, edits, reason })
          : await api.proposeFile(text, reason);
      if (answer.ok) sent();
      else setProblem(answer.problem);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog
      title="Edit the limits"
      close={close}
      footer={
        <div className="flex flex-col gap-2">
          {problem ? (
            <p role="alert" className="max-h-32 overflow-y-auto text-sm whitespace-pre-wrap text-crimson">
              {problem}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Why you change it"
              className={`${FIELD} min-w-40 flex-1`}
              placeholder="Why? For your own record"
              maxLength={2_000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!ready || sending || !changed} onClick={() => void send()}>
              Read it over and approve
            </Button>
          </div>
        </div>
      }
    >
      <Tabs
        name="limits"
        label="How to edit"
        tabs={[
          { id: "numbers", label: "Numbers" },
          { id: "file", label: "Whole file" },
        ]}
        value={tab}
        change={setTab}
        className="mb-3"
      />
      <div {...tabPanel("limits", "numbers")} hidden={tab !== "numbers"}>
        {form ? (
          <ul className="flex flex-col gap-4">
            {form.limits.map((limit) => (
              <li key={limit.index}>
                <p className="text-sm font-medium">
                  {limit.name}
                  {limit.about ? <span className="ml-2 font-normal text-ash">{limit.about}</span> : null}
                </p>
                <p className="mb-1 text-xs text-ash">{limit.asks}</p>
                <div className="flex flex-wrap gap-3">
                  {limit.fields.map((field, at) => (
                    <label key={keyOf(limit, at)} className="flex items-center gap-1.5 text-xs text-ash">
                      {field.label}
                      <input
                        className={`${FIELD} w-24 text-right font-mono`}
                        inputMode="decimal"
                        value={typed[keyOf(limit, at)] ?? String(field.value)}
                        onChange={(event) => setTyped((it) => ({ ...it, [keyOf(limit, at)]: event.target.value }))}
                      />
                      {field.field === "count" ? "" : limit.unit}
                    </label>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ash">{formProblem ?? "Reading the limits…"}</p>
        )}
        {edits === undefined ? (
          <p role="alert" className="mt-3 text-sm text-amber">
            ? One of these isn&apos;t a number yet.
          </p>
        ) : null}
        <p className="mt-4 text-xs text-ash">
          To add or remove a requirement, or change a load or the material, ask the agent or edit the whole file.
        </p>
      </div>
      <div {...tabPanel("limits", "file")} hidden={tab !== "file"} className="flex flex-col gap-2">
        {file?.exists && !file.approved ? (
          <p className="text-sm text-amber">
            ? This is the file as it is now, which you haven&apos;t approved. Your change is compared with the last
            approved one in the review.
          </p>
        ) : null}
        <label className="text-xs text-ash" htmlFor="requirements-text">
          requirements.yaml
        </label>
        <textarea
          id="requirements-text"
          className={`${FIELD} min-h-72 font-mono`}
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
    </Dialog>
  );
}
