import * as process from 'process'

import { createMigrationDataSource } from './src/platform/database/migration-data-source'

export default createMigrationDataSource(process.env)
