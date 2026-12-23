import type { DataSource } from 'typeorm'

import { Injectable } from '@nestjs/common'

import type { Hit, Layers, LibraryPort, Project } from '@/modules/editing/application/ports/library.port'

import { DatabaseModule } from '@/platform/database/database.module'

@Injectable()
export class LibraryAdapter implements LibraryPort {
  public constructor(@DatabaseModule.InjectDataSource() private readonly db: DataSource) { }

  public async labels(owner: string): Promise<string[]> {
    const rows = await this.db.query<{ label: string }[]>('SELECT label FROM main.named_objects WHERE owner_id=$1 ORDER BY job_id LIMIT 32', [owner])

    return rows.map(row => row.label)
  }

  public async original(owner: string, session: string): Promise<Buffer | null> {
    const [row] = await this.db.query<{ content: Buffer }[]>(`
      SELECT a.content FROM main.edit_sessions s
      JOIN main.revisions r ON s.id = r.session_id AND r.number = 1
      JOIN main.assets a ON a.id = r.image_asset_id AND a.owner_id = s.owner_id
      WHERE s.owner_id = $1 AND s.id = $2
    `, [owner, session])

    return row?.content ?? null
  }

  public async layers(project: Project): Promise<Layers | null> {
    const [row] = await this.db.query<Layers[]>(`
      SELECT fields,selection,lighting,backdrop FROM main.layers l JOIN main.edit_sessions s ON s.id=l.session_id
      WHERE s.owner_id=$1 AND s.id=$2 AND l.revision=$3
    `, [project.owner, project.session, project.revision])

    return row ?? null
  }

  public search(owner: string, query: { text: string, vector: number[] | null }): Promise<Hit[]> {
    return this.db.query<Hit[]>(`
      WITH owned AS MATERIALIZED (
        SELECT * FROM main.named_objects WHERE owner_id=$1
      )
      SELECT job_id AS id,label,subject,crop,
        CASE WHEN lower(label)=lower($2) OR ($2<>'' AND strpos(lower(label||' '||subject||' '||description),lower($2))>0) THEN 1
        ELSE coalesce(1-(embedding <=> $3::vector),0) END AS score
      FROM owned WHERE $3::vector IS NOT NULL OR lower(label)=lower($2)
      ORDER BY (lower(label)=lower($2)) DESC,score DESC,job_id LIMIT 5
    `, [owner, query.text, query.vector === null ? null : JSON.stringify(query.vector)])
  }
}
