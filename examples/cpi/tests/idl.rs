use std::fs;

/// The paths in the type names that `declare_program!` rejects, and what replaces them in
/// `idls/zap.json`.
const RENAMES: [(&str, &str); 4] = [
    ("cp_amm::state::pool::", "DammV2"),
    ("dlmm::dlmm::types::", "Dlmm"),
    ("dlmm_pro::dlmm_pro::accounts::", "DlmmPro"),
    ("dlmm_pro::dlmm_pro::types::", "DlmmPro"),
];

#[test]
fn idl_is_the_sdk_idl_with_renamed_types() {
    let example = env!("CARGO_MANIFEST_DIR");
    let mut expected = fs::read_to_string(format!("{example}/../../src/idl/zap/idl.json")).unwrap();
    for (from, to) in RENAMES {
        expected = expected.replace(from, to);
    }

    let actual = fs::read_to_string(format!("{example}/idls/zap.json")).unwrap();

    assert!(
        actual == expected,
        "copy src/idl/zap/idl.json to idls/zap.json and apply RENAMES"
    );
}
