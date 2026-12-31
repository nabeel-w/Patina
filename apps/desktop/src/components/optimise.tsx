"use client";

import type { Slider } from "@patina/app-protocol";
import { Button, Dialog } from "@patina/ui";
import { useState } from "react";
import { type Allowed, cm3, difference, firstForm, type SearchForm, searchFrom } from "@/lib/search.ts";
import type { Design } from "@/lib/use-design.ts";

const FIELD = "rounded-md border border-seam bg-slag px-2 py-1 text-right font-mono text-sm text-bone";

/** Which sizes a search may change, and how far (#259). Starting it changes nothing in the project. */
export function OptimiseDialog({
  design,
  ready,
  close,
  before,
  keep,
}: {
  design: Design;
  ready: boolean;
  close: () => void;
  /** The form as it was last started, so that carrying on needs no typing. */
  before?: SearchForm | undefined;
  keep: (form: SearchForm) => void;
}) {
  const sliders = design.sliders ?? [];
  const [form, setForm] = useState(() => firstForm(sliders, before));
  const [problem, setProblem] = useState<string>();
  const change = (slider: Slider, part: Partial<Allowed>) => {
    setProblem(undefined);
    setForm((it) => {
      const before = it.sizes[slider.name] ?? { may: false, from: "", to: "" };
      return { ...it, sizes: { ...it.sizes, [slider.name]: { ...before, ...part } } };
    });
  };
  const start = () => {
    const asked = searchFrom(form, sliders, (it) => design.moved[it.name]?.value ?? it.saved);
    if ("problem" in asked) return setProblem(asked.problem);
    keep(form);
    void design.optimise(asked.search);
    close();
  };
  return (
    <Dialog
      title="Make it lighter"
      close={close}
      footer={
        <div className="flex flex-col gap-2">
          {problem ? (
            <p role="alert" className="text-sm text-amber">
              ? {problem}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!ready || design.status?.running} onClick={start}>
              Start looking
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <p>
          Patina tries other sizes, without any AI, and looks for the lightest part that keeps to your requirements. It
          changes nothing by itself, and you can stop it at any time.
        </p>
        <p className="text-amber">
          ? It knows only your requirements. Untick a size that has to stay for another reason, such as a hole for a
          screw that you have.
        </p>
        <ul className="flex flex-col gap-3">
          {sliders.map((slider) => {
            const allowed = form.sizes[slider.name];
            const id = `may-${slider.name}`;
            return (
              <li key={slider.name} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="flex min-w-0 items-center gap-2">
                  <input
                    id={id}
                    type="checkbox"
                    className="size-4 shrink-0 accent-copper"
                    checked={allowed?.may ?? false}
                    onChange={(event) => change(slider, { may: event.target.checked })}
                  />
                  <label htmlFor={id}>{slider.label}</label>
                </span>
                {allowed?.may ? (
                  <span className="flex items-center gap-1.5 text-xs text-ash">
                    <input
                      aria-label={`${slider.label}, smallest`}
                      className={`${FIELD} w-20`}
                      inputMode="decimal"
                      value={allowed.from}
                      onChange={(event) => change(slider, { from: event.target.value })}
                    />
                    to
                    <input
                      aria-label={`${slider.label}, largest`}
                      className={`${FIELD} w-20`}
                      inputMode="decimal"
                      value={allowed.to}
                      onChange={(event) => change(slider, { to: event.target.value })}
                    />
                    <span className="w-7 font-mono">{slider.unit ?? ""}</span>
                  </span>
                ) : (
                  <span className="text-xs text-ash">
                    stays {design.moved[slider.name]?.value ?? slider.saved} {slider.unit ?? ""}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-ash">
          {(["trials", "minutes"] as const).map((field) => (
            <label key={field} className="flex items-center gap-2">
              {field === "trials" ? "Designs to try, at most" : "Minutes, at most"}
              <input
                className={`${FIELD} w-20`}
                inputMode="decimal"
                value={form[field]}
                onChange={(event) => {
                  setProblem(undefined);
                  setForm({ ...form, [field]: event.target.value });
                }}
              />
            </label>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

/** What a search tried so far, and the sizes that it proposes. Neither is a result, so nothing here says "passed". */
export function SearchCard({ design, ready }: { design: Design; ready: boolean }) {
  const { search, outdatedSearch, sliders = [], status } = design;
  if (!search) return null;
  const running = status?.kind === "optimise" && status.running;
  const label = (name: string) => sliders.find((it) => it.name === name)?.label ?? name;
  const unit = (name: string) => {
    const it = sliders.find((slider) => slider.name === name)?.unit;
    return it ? ` ${it}` : "";
  };
  const { proposal, lightest } = search;
  if (proposal)
    return (
      <section aria-label="Sizes that were found" className="flex flex-col gap-3 rounded-md border border-copper p-3">
        <h3 className="text-sm font-semibold">
          {proposal.volumeMm3.value < proposal.volumeMm3.was ? "Lighter sizes found" : "Sizes found"}
        </h3>
        <table className="w-full text-sm">
          <tbody>
            {proposal.sizes.map((it) => (
              <tr key={it.name}>
                <th scope="row" className="py-0.5 text-left font-normal text-ash">
                  {label(it.name)}
                </th>
                <td className="py-0.5 text-right font-mono">
                  {it.was} → {it.value}
                  {unit(it.name)}
                </td>
              </tr>
            ))}
            <tr className="border-t border-seam">
              <th scope="row" className="py-1 text-left font-normal text-ash">
                Material
              </th>
              <td className="py-1 text-right font-mono">
                {cm3(proposal.volumeMm3.was)} → {cm3(proposal.volumeMm3.value)}, {difference(proposal.volumeMm3)}
              </td>
            </tr>
          </tbody>
        </table>
        <p className="text-xs text-ash">
          {proposal.confirmed
            ? `Built again with ${proposal.voxelSizeMm} mm voxels, and it kept to every requirement there. It isn't a result until you save a version.`
            : `Only a candidate. Nothing failed with ${proposal.voxelSizeMm} mm voxels, but Patina can't pass or fail these for any part yet:`}
        </p>
        {proposal.confirmed ? null : (
          <ul className="list-disc pl-4 text-xs text-ash">
            {proposal.open.map((it) => (
              <li key={it}>{it}</li>
            ))}
          </ul>
        )}
        {proposal.presentHolds ? null : (
          <p className="text-xs text-amber">
            {proposal.presentHolds === false
              ? "? The design as it is now isn't good enough itself, so this one may be heavier."
              : "? The design as it is now couldn't be built with fine voxels, so it isn't known whether it is good enough itself."}
          </p>
        )}
        {outdatedSearch ? (
          <p role="alert" className="text-xs text-amber">
            ? The model, the requirements or the saved sizes changed since this search, so it says nothing about the
            part any more. Look again.
          </p>
        ) : (
          <p className="text-xs text-amber">? Look at each size. The search knew only your requirements.</p>
        )}
        <span className="flex flex-wrap gap-2">
          {outdatedSearch ? null : (
            <Button variant="primary" disabled={!ready || status?.running} onClick={() => void design.adopt(proposal)}>
              Use these sizes
            </Button>
          )}
          <Button onClick={design.forget}>Leave them</Button>
        </span>
      </section>
    );
  if (!running) return null;
  return (
    <section aria-label="The search so far" className="flex flex-col gap-2 rounded-md border border-seam p-3 text-xs">
      <p className="text-sm">
        {search.tried} {search.tried === 1 ? "design" : "designs"} tried, {search.good} worth a closer look.
      </p>
      {lightest?.volumeMm3 === undefined ? null : (
        <p>
          Lightest of those so far: <span className="font-mono">{cm3(lightest.volumeMm3)}</span>. Nothing is sure until
          it is built again with fine voxels.
        </p>
      )}
      <ul className="flex flex-col gap-1.5 text-ash">
        {search.recent.map((it) => (
          <li key={it.number}>
            <span className="font-mono text-bone">
              {it.sizes.map((size) => `${label(size.name)} ${size.value}`).join(", ")}
            </span>
            {it.volumeMm3 === undefined ? "" : `, ${cm3(it.volumeMm3)}`}. {it.text}
          </li>
        ))}
      </ul>
    </section>
  );
}
