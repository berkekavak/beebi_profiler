# PE + MDO Databricks Jobs — Exploration Findings

## Job 1: PE_End_To_End_Pipeline (`987166968405277`)

### Purpose
Ingests raw sales/discount/pricing history and runs a full Price Elasticity (PE) modelling pipeline per product × store combination. Produces scenario-level demand and revenue predictions for each discount level.

### Pipeline Tasks (in order)
| Task key | Script | Condition |
|---|---|---|
| `check_run_base_data` | condition: `run_base_data == "yes"` | always runs |
| `base_data_build` | `generic_pe_base_data_builder.py` | if condition = true |
| `skip_base_data` | `skip_basedata_trigger.py` | if condition = false |
| `feature_engineering` | `pe_causal_feature_engineering_dev.py` | after base_data step |
| `causal_mixed_linear_model` | `causal_model_dev.py` | after features |
| `predictive_model_arma` | `predictive_model_dev.py` | after causal model |
| `final_price_elasticity_engine` | `price_elasticity_engine.py` | after predictive model |

### Key Input Parameters
| Parameter | Default | Description |
|---|---|---|
| `input_path` | `workspace.default.m5_pe_generic_input_flat` | Delta table or volume CSV path |
| `input_format` | `delta` | `delta` or `csv` |
| `output_schema` | `workspace.default` | Unity Catalog schema for output tables |
| `table_prefix` | `m5_pe` | Prefix for all output table names |
| `run_base_data` | `yes` | Whether to re-build base data or skip |
| `time_grain` | `daily` | Aggregation level |
| `allowed_scenario_discounts` | `0,0.05,0.075,0.10,0.15,0.20` | Discount scenarios to evaluate |
| `max_discount` | `0.20` | Hard cap on discount |
| Column mappings | See below | Maps generic columns to dataset-specific names |

**Column mapping parameters:**
`product_col`, `store_col`, `date_col`, `week_col`, `quantity_col`, `price_col`, `base_price_col`, `discount_col`, `category_col`, `product_type_col`, `product_division_col`, `country_col`, `gender_col`, `stock_col`, `inventory_col`

### Key Output Tables (`{output_schema}.{table_prefix}_*`)
| Table suffix | Description |
|---|---|
| `_pe_price_elasticity_engine_output_dev` | **Main output** — full scenario predictions per article × store |
| `_mdo_input_ready` | Filtered subset valid for MDO (valid_for_mdo_input = 1) |
| `_pe_causal_features_dev` | Engineered features used in causal model |
| `_pe_sales_discount_coefficients` | Causal model discount effect coefficients |
| `_pe_predictive_scenario_output` | ARMA predictive model scenario output |
| `_pe_model_validation_summary` | Model QA stats |
| `_pe_data_quality_gate_summary` | Data quality gates summary |
| `_base_data_table` | Cleaned base sales data |
| `_raw_delta` | Raw ingested delta (if CSV input) |

### Main Output Table Columns (`_pe_price_elasticity_engine_output_dev`)
**Dimensions:** `date`, `wm_yr_wk`, `pe_article`, `pe_store_group`, `pe_article_store_group`, `pe_category`, `pe_product_type`, `pe_product_division`, `pe_country`

**Pricing:** `current_discount`, `scenario_discount`, `base_unit_price`, `scenario_unit_price`

**Predictions:** `actual_quantity`, `predicted_deuplifted_quantity`, `predictive_scenario_quantity`, `predictive_scenario_probability`, `predictive_expected_quantity`

**Elasticity:** `estimated_elasticity`, `elasticity_source`, `elasticity_status`, `discount_effect_coefficient_1..4`, `coefficient_level`, `coefficient_source`

**Lifts:** `base_expected_revenue`, `scenario_expected_revenue`, `expected_quantity_lift_pct`, `expected_revenue_lift_pct`, `price_change_pct`

**Validity flags:** `valid_for_price_elasticity`, `valid_for_mdo_input`, `stock_available_flag`, `inventory_available_flag`

**Model diagnostics:** `history_days`, `price_variation`, `discount_variation`, `prediction_confidence`, `use_sales_arma_correction`, `arma_residual_correction`, `model_created_at`

---

## Job 2: MDO_End_To_End_Pipeline (`754415129141382`)

### Purpose
Takes PE output (specifically `_mdo_input_ready`) and runs a Markdown Discount Optimisation engine. For each article × store it selects the optimal discount scenario to maximise the chosen objective (revenue or units).

### Pipeline Tasks
| Task key | Script |
|---|---|
| `mdo_phase1_engine` | `generic_mdo_phase1_engine.py` |

### Key Input Parameters
| Parameter | Default | Description |
|---|---|---|
| `output_schema` | `workspace.default` | Must match PE output schema |
| `table_prefix` | `m5_pe` | Must match PE table prefix |
| `allowed_scenario_discounts` | `0,0.05,0.075,0.10,0.15,0.20` | Discount scenarios to consider |
| `max_discount` | `0.20` | Hard cap |
| `max_abs_elasticity` | `11` | Outlier elasticity cap |
| `mdo_ready_threshold` | `0.70` | Min % of items meeting readiness for the run to be valid |
| `mdo_objective` | `revenue` | Optimisation objective (`revenue` or `units`) |
| `min_history_days` | `30` | Min data history required per item |
| `min_price_variation` | `0` | Min price variation required |
| `min_discount_variation` | `0.01` | Min discount variation required |
| `min_prediction_confidence` | `0.60` | Min model confidence score |
| `min_sales_uplift_pct` | `0` | Min sales uplift for a scenario to be recommended |

### Key Output Tables (`{output_schema}.{table_prefix}_*`)
| Table suffix | Description |
|---|---|
| `_mdo_phase1_final_recommendation` | **Main output** — one row per article × store with the winning discount |
| `_mdo_phase1_quality_summary` | Single-row run-level readiness and coverage stats |
| `_mdo_phase1_scenario_rule_output` | Full detail of all scenarios evaluated per item |

### Final Recommendation Table Columns (`_mdo_phase1_final_recommendation`)
`pe_article`, `pe_store_group`, `date`, `current_discount`, `recommended_discount`, `base_unit_price`, `recommended_price`, `recommended_expected_quantity`, `recommended_expected_revenue`, `recommended_quantity_lift_pct`, `recommended_revenue_lift_pct`, `recommended_elasticity`, `action_flag`, `reason_code`, `created_timestamp`

- `action_flag` values: `Include` | `Exclude` | `No Change`
- `reason_code`: human-readable explanation of why that scenario was chosen or excluded

### Quality Summary Table Columns (`_mdo_phase1_quality_summary`)
`total_scenario_rows`, `valid_for_mdo_input_rows`, `mdo_ready_pct`, `mdo_readiness_status`, `include_count`, `exclude_count`, `no_change_count`, `markdown_change_recommendation_count`, `mdo_ready_threshold`, `created_timestamp`

---

## Data Flow

```
[Input CSV / Delta table]
        │
        ▼
PE_End_To_End_Pipeline (987166968405277)
  └── outputs ──► {prefix}_pe_price_elasticity_engine_output_dev
                  {prefix}_mdo_input_ready
        │
        ▼
MDO_End_To_End_Pipeline (754415129141382)
  └── outputs ──► {prefix}_mdo_phase1_final_recommendation   ← main UI table
                  {prefix}_mdo_phase1_quality_summary         ← run stats
                  {prefix}_mdo_phase1_scenario_rule_output    ← scenario detail
```

---

## Table Naming Convention

All tables follow: `workspace.default.{table_prefix}_{table_suffix}`

At runtime `table_prefix` = `beebi_ui_current` (set per job run by the UI), so the live tables are:
- `workspace.default.beebi_ui_current_mdo_phase1_final_recommendation`
- `workspace.default.beebi_ui_current_mdo_phase1_quality_summary`
- `workspace.default.beebi_ui_current_pe_price_elasticity_engine_output_dev`

---

## Reference UI Source (`ui-mdo/` — for reference only, not deployed)
See `FINDINGS_UI_MDO.md` for UI implementation analysis.
