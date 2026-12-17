    fig = px.histogram(
        data_frame=trial.replication_df,
        x="mean_q_time_nurse",
    )
    fig.update_layout(
        xaxis_title="Mean nurse queue time",
        yaxis_title="Number of replications"
    )
    st.plotly_chart(fig)