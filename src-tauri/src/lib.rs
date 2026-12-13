mod analyzer;
mod backup;
mod backup_meta;
mod backup_plan;
mod backup_zip;
mod chrome;
mod commands;
mod dataio;
mod deploy;
mod devtools;
mod guard;
mod health;
mod icon;
mod install;
mod jobs;
mod login_port;
mod net;
mod orginfo;
mod packages;
mod pools;
mod records;
mod relaunch;
mod restore;
mod sandboxes;
mod settings;
mod sf;
mod snippets;
mod store;
mod transfer;
mod users;
mod xlsx;

use commands::AppState;
use settings::Settings;
use tauri::Manager;

pub fn run() {
    // After an update, the old copy starts this executable to reopen the app once it quits.
    #[cfg(target_os = "macos")]
    relaunch::run_helper_if_asked();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Used from Rust only (pools::expiry_notify); the window can't call it directly.
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let dir = app.path().app_config_dir()?;
            let settings = Settings::load(&dir);
            // The installed app carries the default icon, so only another choice needs applying.
            if settings.app_icon != icon::DEFAULT {
                icon::apply(app.handle(), &settings.app_icon);
            }
            app.manage(AppState {
                sf: tokio::sync::Mutex::new(None),
                settings: std::sync::Mutex::new(settings),
                dir,
                login_cancel: std::sync::Mutex::new(None),
                scratch_cancel: std::sync::Mutex::new(None),
                query_cancel: std::sync::Mutex::new(None),
                graphql_cancel: std::sync::Mutex::new(None),
                apex_cancel: std::sync::Mutex::new(None),
                last_saved: std::sync::Mutex::new(None),
                import: std::sync::Mutex::new(Vec::new()),
                org_classes: std::sync::Mutex::new(Default::default()),
                analyzer_cancel: std::sync::Mutex::new(None),
                analyzer_rules_cancel: std::sync::Mutex::new(None),
                analyzer_reports: std::sync::Mutex::new(Vec::new()),
                data: std::sync::Mutex::new(Default::default()),
                backup: std::sync::Mutex::new(Default::default()),
                restore: std::sync::Mutex::new(Default::default()),
                deploy: std::sync::Mutex::new(Default::default()),
                compare_cancel: std::sync::Mutex::new(None),
                retrieve_cancel: std::sync::Mutex::new(None),
            });
            // Scheduled backups run while the app is open.
            backup_plan::start_clock(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            store::app_from_store,
            commands::cli_info,
            commands::cli_rescan,
            commands::cli_locate,
            commands::cli_latest,
            commands::cli_update,
            commands::cli_install,
            commands::org_list,
            commands::org_display,
            commands::org_open,
            commands::org_login_web,
            commands::org_login_cancel,
            commands::org_create_scratch,
            commands::org_create_scratch_cancel,
            commands::org_logout,
            commands::alias_set,
            commands::config_default,
            commands::data_query,
            commands::data_query_cancel,
            commands::sobject_list,
            commands::sobject_describe,
            commands::graphql_query,
            commands::graphql_cancel,
            commands::apex_run,
            commands::apex_cancel,
            commands::save_file,
            commands::save_png,
            commands::save_xlsx,
            commands::reveal_saved,
            commands::window_buttons,
            commands::connections_export,
            commands::connections_open,
            commands::connections_import,
            commands::connections_close,
            devtools::logs_list,
            devtools::log_body,
            devtools::logs_delete,
            devtools::trace_list,
            devtools::trace_start,
            devtools::trace_stop,
            devtools::users_find,
            devtools::trace_special,
            devtools::code_find,
            devtools::test_classes,
            devtools::test_run,
            devtools::test_progress,
            devtools::test_result,
            devtools::test_abort,
            devtools::test_runs,
            devtools::coverage_list,
            devtools::coverage_detail,
            jobs::jobs_list,
            jobs::jobs_abort,
            records::records_delete,
            records::records_delete_stop,
            records::record_get,
            records::record_update,
            records::sobject_prefixes,
            orginfo::org_overview,
            orginfo::org_sandboxes,
            orginfo::org_limits,
            orginfo::org_licenses,
            orginfo::org_packages,
            orginfo::org_wallet,
            health::org_health,
            snippets::snippets_list,
            snippets::snippets_save,
            snippets::snippets_rename,
            snippets::snippets_delete,
            pools::pools_list,
            pools::pool_save,
            pools::pool_delete,
            pools::pool_take,
            pools::pool_forget,
            pools::pool_create_org,
            pools::pool_fill_stop,
            pools::pool_delete_org,
            pools::expiry_notify,
            commands::pick_folder,
            packages::package_list,
            packages::package_versions,
            packages::package_builds,
            packages::package_build_report,
            packages::package_build,
            packages::package_promote,
            packages::package_create,
            packages::package_install,
            packages::package_install_report,
            packages::package_project,
            sandboxes::sandbox_list,
            sandboxes::sandbox_templates,
            sandboxes::sandbox_create,
            sandboxes::sandbox_refresh,
            sandboxes::sandbox_sign_in,
            sandboxes::sandbox_activate,
            sandboxes::sandbox_delete,
            sandboxes::sandbox_notify,
            analyzer::analyzer_tools,
            analyzer::analyzer_install,
            analyzer::project_inspect,
            analyzer::analyzer_run,
            analyzer::analyzer_cancel,
            analyzer::analyzer_rules,
            analyzer::analyzer_rules_cancel,
            analyzer::analyzer_source,
            analyzer::analyzer_open_file,
            analyzer::analyzer_open_report,
            dataio::data_file_pick,
            dataio::data_file_open,
            dataio::data_file_close,
            dataio::data_import_check,
            dataio::data_import_start,
            dataio::data_job,
            dataio::data_job_abort,
            dataio::data_import_results,
            dataio::data_results_save,
            dataio::data_export_start,
            dataio::data_export_finish,
            backup::backup_objects,
            backup::backup_count,
            backup::backup_start,
            backup::backup_status,
            backup::backup_stop,
            backup_plan::backup_plan_get,
            backup_plan::backup_plan_set,
            backup_plan::backup_history,
            backup_plan::backup_manifest,
            backup_plan::backup_reveal,
            backup_plan::backup_delete,
            restore::restore_source,
            restore::restore_compare,
            restore::restore_status,
            restore::restore_stop,
            restore::restore_clear,
            restore::restore_apply,
            restore::restore_reveal,
            deploy::deploy_inventory,
            deploy::deploy_ignore_file,
            deploy::deploy_source_read,
            deploy::deploy_source_save,
            deploy::manifest_list,
            deploy::manifest_read,
            deploy::manifest_save,
            deploy::metadata_types,
            deploy::metadata_members,
            deploy::deploy_compare,
            deploy::deploy_compare_cancel,
            deploy::deploy_compare_close,
            deploy::deploy_compare_file,
            deploy::deploy_start,
            deploy::deploy_status,
            deploy::deploy_cancel,
            deploy::deploy_quick,
            deploy::deploy_history,
            deploy::retrieve_start,
            deploy::retrieve_cancel,
            relaunch::app_relaunch,
            users::users_search,
            users::users_counts,
            users::user_detail,
            users::permsets_list,
            users::permsets_assign,
            users::permsets_remove,
            users::user_login_set,
            users::user_password_reset,
            users::user_open,
            commands::settings_get,
            commands::settings_set,
        ])
        .run(tauri::generate_context!())
        .expect("error while running sfDesk");
}
