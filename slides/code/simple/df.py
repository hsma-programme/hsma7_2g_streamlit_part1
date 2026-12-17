    underlying = trial.replication_df[
        [
            "replication_id",
            "patient_counter",
            "mean_q_time_nurse",
            "sd_q_time_nurse",
            "perc_90_q_time_nurse",
        ]
    ]

    st.dataframe(underlying)