import type { DynamicModule } from '@nestjs/common'

import type { CreateModuleParams } from '@/platform/bootstrap/types/create-module-params'

import { EditingModule } from './editing/editing.module'

export const getModules = (params: CreateModuleParams): DynamicModule[] => [EditingModule.forRootAsync(params)]
