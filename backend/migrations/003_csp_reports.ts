import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('csp_reports', (table) => {
    table.increments('id').primary();
    table.timestamp('received_at').notNullable().defaultTo(knex.fn.now());
    table.text('document_uri');
    table.string('violated_directive', 255);
    table.string('effective_directive', 255);
    table.text('blocked_uri');
    table.text('source_file');
    table.integer('line_number');
    table.string('disposition', 64);
    table.jsonb('raw_report').notNullable();

    table.index(['received_at'], 'idx_csp_reports_received_at');
    table.index(['violated_directive'], 'idx_csp_reports_violated_directive');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('csp_reports');
}