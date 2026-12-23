export const LIBRARY_PORT = Symbol('LIBRARY_PORT')

export interface Project {
  owner: string
  revision: number
  session: string
}

export interface Fields {
  accent?: string
  background: string
  headline: string
  logo: string
  price: string
  size?: string
  state?: Record<string, unknown>
  styles?: string[]
}

export interface Layers {
  backdrop?: Buffer | null
  lighting: string[]
  fields: Fields | null
  selection: Buffer | null
}

export interface NamedObject {
  crop: Buffer
  description: string
  label: string
  mask: Buffer
  subject: string
  vector: number[]
}

export interface Hit {
  crop: Buffer
  id: string
  label: string
  score: number
  subject: string
}

export interface LibraryPort {
  labels(owner: string): Promise<string[]>
  original(owner: string, session: string): Promise<Buffer | null>
  layers(project: Project): Promise<Layers | null>
  search(owner: string, query: { text: string, vector: number[] | null }): Promise<Hit[]>
}
