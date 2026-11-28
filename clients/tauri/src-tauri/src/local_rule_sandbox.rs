use std::sync::OnceLock;

use wasmi::{Config, Engine, Instance, Module, Store, StoreLimits, StoreLimitsBuilder};

use crate::local_review_rules::Finding;

const GUEST_WASM: &[u8] = include_bytes!("../assets/local-review.wasm");
const SOURCE_LIMIT: usize = 256 * 1024;
const RESULT_LIMIT: usize = 16 * 1024;
const LINEAR_MEMORY_LIMIT: usize = 16 * 1024 * 1024;
const INSTRUCTION_FUEL: u64 = 120_000_000;

const ENGINE_UNAVAILABLE: &str = "本机审查沙箱暂不可用。";
const RUN_FAILED: &str = "本机规则审查未完成。";

struct RuleSandbox {
    engine: Engine,
    module: Module,
}

impl RuleSandbox {
    fn new(bytes: &[u8]) -> Result<Self, String> {
        let mut config = Config::default();
        config.consume_fuel(true).allow_start_fn(false);
        let engine = Engine::new(&config);
        let module = Module::new(&engine, bytes).map_err(|_| ENGINE_UNAVAILABLE.to_owned())?;
        if module.imports().next().is_some() {
            return Err(ENGINE_UNAVAILABLE.into());
        }
        Ok(Self { engine, module })
    }

    fn inspect(&self, source: &str, fuel: u64) -> Result<Vec<Finding>, String> {
        if source.len() > SOURCE_LIMIT {
            return Err("文件超过本机审查上限。".into());
        }
        let limits = StoreLimitsBuilder::new()
            .memory_size(LINEAR_MEMORY_LIMIT)
            .instances(1)
            .memories(1)
            .tables(1)
            .table_elements(1024)
            .trap_on_grow_failure(true)
            .build();
        let mut store = Store::new(&self.engine, limits);
        store.limiter(|limits: &mut StoreLimits| limits);
        store.set_fuel(fuel).map_err(|_| ENGINE_UNAVAILABLE.to_owned())?;
        let instance = Instance::new(&mut store, &self.module, &[])
            .map_err(|_| ENGINE_UNAVAILABLE.to_owned())?;
        let memory = instance.get_memory(&store, "memory").ok_or(ENGINE_UNAVAILABLE)?;
        let allocate = instance.get_typed_func::<u32, u32>(&store, "allocate_source")
            .map_err(|_| ENGINE_UNAVAILABLE.to_owned())?;
        let run = instance.get_typed_func::<(u32, u32), u64>(&store, "inspect_source")
            .map_err(|_| ENGINE_UNAVAILABLE.to_owned())?;
        let length = source.len() as u32;
        let pointer = allocate.call(&mut store, length).map_err(|_| RUN_FAILED.to_owned())?;
        if pointer == 0 {
            return Err(RUN_FAILED.into());
        }
        memory.write(&mut store, pointer as usize, source.as_bytes())
            .map_err(|_| RUN_FAILED.to_owned())?;
        let result = run.call(&mut store, (pointer, length)).map_err(|_| RUN_FAILED.to_owned())?;
        let output = (result & u64::from(u32::MAX)) as usize;
        let size = (result >> 32) as usize;
        if output == 0 || !(2..=RESULT_LIMIT).contains(&size) {
            return Err(RUN_FAILED.into());
        }
        let mut payload = vec![0; size];
        memory.read(&store, output, &mut payload).map_err(|_| RUN_FAILED.to_owned())?;
        serde_json::from_slice(&payload).map_err(|_| RUN_FAILED.into())
    }
}

pub(crate) fn inspect(source: &str) -> Result<Vec<Finding>, String> {
    static SANDBOX: OnceLock<Result<RuleSandbox, String>> = OnceLock::new();
    SANDBOX.get_or_init(|| RuleSandbox::new(GUEST_WASM))
        .as_ref()
        .map_err(Clone::clone)?
        .inspect(source, INSTRUCTION_FUEL)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_review_matches_the_rules_and_retains_only_findings() {
        let source = "纯文本\r\nlet synthetic = 21";
        let expected = crate::local_review_rules::inspect(source);
        let actual = inspect(source).unwrap();
        assert_eq!(serde_json::to_value(&actual).unwrap(), serde_json::to_value(&expected).unwrap());
        assert_eq!(actual[0].rule, "missing_final_newline");
        assert_eq!(actual[0].line, 2);
    }

    #[test]
    fn empty_and_full_size_inputs_stay_within_the_budget() {
        assert!(inspect("").unwrap().is_empty());
        assert!(inspect(&"\n".repeat(SOURCE_LIMIT)).unwrap().is_empty());
        assert!(inspect(&"x".repeat(SOURCE_LIMIT + 1)).is_err());
    }

    #[test]
    fn rejects_results_when_code_runs_out_of_fuel() {
        let sandbox = RuleSandbox::new(GUEST_WASM).unwrap();
        let error = sandbox.inspect(&"x\n".repeat(1024), 50).unwrap_err();
        assert_eq!(error, RUN_FAILED);
    }

    #[test]
    fn rejects_wasm_that_requires_an_import() {
        let module = [
            0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0,
            2, 9, 1, 3, 101, 110, 118, 1, 120, 0, 0,
        ];
        assert!(RuleSandbox::new(&module).is_err());
    }
}
