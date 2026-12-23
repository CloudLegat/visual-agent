import type { EditJobMessage } from '@/modules/editing/application/dto/edit-job-message.dto'

export class ProcessEditJobCommand {
  public constructor(public readonly message: EditJobMessage) {}
}
