type Correction = { readonly type: string; readonly published: string; readonly sent: string }

const CORRECTIONS: readonly Correction[] = [
  { type: "Poi", published: "richness?: string;", sent: "richness?: number;" },
  { type: "FacilityJobListResponse", published: "jobs: Array<JobView>;", sent: "jobs: Array<JobView> | null;" },
]

export const corrected = (types: string): string => CORRECTIONS.reduce((text, { type, published, sent }) => {
  const from = text.indexOf(`export type ${type} = {`)
  const to = text.indexOf("\n};", from)
  const at = text.indexOf(published, from)
  if (from < 0 || at < 0 || at > to) throw new Error(`${type} no longer publishes "${published}"; look whether its correction is still needed`)
  return text.slice(0, at) + sent + text.slice(at + published.length)
}, types)
